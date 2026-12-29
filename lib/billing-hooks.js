// 计费钩子：预扣费（hold）→ 结算（多退少补）→ 失败退款。
// 计费安全不变量：金额有限、非负、有上界；任何异常不产生负扣费。
import crypto from 'node:crypto';

const MAX_AMOUNT = 1e9;

export function createBillingHooks({ auth, db, audit }) {
  const log = typeof audit === 'function' ? audit : () => {};
  return {
    check(owner) {
      const u = auth.getUser(owner);
      if (!u || u.disabled) return { ok: false, error: '用户不存在或已被禁用' };
      if (!['admin', 'superadmin'].includes(auth.normalizeRole(u.role)) && (Number(u.credits) || 0) <= 0) return { ok: false, error: '用户积分不足，请联系管理员充值' };
      return { ok: true, credits: Number(u.credits) || 0 };
    },
    charge(owner, cost, info) {
      try {
        const r = auth.chargeUserCredits(owner, cost);
        log({ actor: owner, kind: 'credits', action: 'relay.charge', ok: r.ok, detail: `cost=${cost} tokens=${info?.tokens || 0} balance=${r.credits ?? ''}` });
        return r;
      } catch (e) { return { ok: false, error: String(e?.message || e) }; }
    },
    preConsume(owner, info = {}) {
      try {
        const u = auth.getUser(owner);
        const bal = Number(u?.credits) || 0;
        const role = auth.normalizeRole(u?.role);
        const privileged = role === 'admin' || role === 'superadmin';
        if (bal <= 0 && !privileged) return { ok: false, error: '用户积分不足，请联系管理员充值' };
        const est = Number(info.estimate);
        const hold = bal > 0 ? Math.round(Math.min(bal, Math.max(0.01, Number.isFinite(est) && est > 0 ? Math.min(est, MAX_AMOUNT) : 0.01)) * 10000) / 10000 : 0;
        if (hold > 0) {
          const holdRes = auth.chargeUserCredits(owner, hold);
          if (!holdRes.ok) return { ok: false, error: holdRes.error || '预扣费失败' };
        }
        const id = crypto.randomUUID();
        db.prepare(`INSERT INTO billing_reservations (id, key_id, owner, model, provider, reserved, settled, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, 0, 'held', ?)`).run(id, info.keyId || '', owner, info.model || '', '', hold, Date.now());
        return { ok: true, reservationId: id, reserved: hold };
      } catch (e) { return { ok: false, error: '预扣费失败' }; }
    },
    settle(owner, cost, info = {}) {
      try {
        const id = info.reservationId;
        if (!id) return { ok: true };
        const rec = db.prepare('SELECT reserved, status FROM billing_reservations WHERE id = ?').get(id);
        if (!rec || rec.status !== 'held') return { ok: true };
        const c = Number(cost);
        const actual = Number.isFinite(c) && c >= 0 && c <= MAX_AMOUNT ? Math.round(c * 10000) / 10000 : 0;
        const delta = Math.round((actual - (Number(rec.reserved) || 0)) * 10000) / 10000;
        if (delta > 0) auth.chargeUserCredits(owner, delta);
        else if (delta < 0) auth.refundUserCredits(owner, -delta);
        db.prepare(`UPDATE billing_reservations SET settled = ?, status = 'settled', settled_at = ? WHERE id = ?`).run(actual, Date.now(), id);
        log({ actor: owner, kind: 'credits', action: 'billing.settle', ok: true, detail: `reserved=${rec.reserved} settled=${actual} delta=${delta}` });
        return { ok: true, delta };
      } catch { return { ok: true }; }
    },
    refund(owner, info = {}) {
      try {
        const id = info.reservationId;
        if (!id) return { ok: true };
        const rec = db.prepare('SELECT reserved, status FROM billing_reservations WHERE id = ?').get(id);
        if (!rec || rec.status !== 'held') return { ok: true };
        auth.refundUserCredits(owner, Number(rec.reserved) || 0);
        db.prepare(`UPDATE billing_reservations SET status = 'refunded', settled_at = ? WHERE id = ?`).run(Date.now(), id);
        log({ actor: owner, kind: 'credits', action: 'billing.refund', ok: true, detail: `reserved=${rec.reserved}` });
        return { ok: true };
      } catch { return { ok: true }; }
    },
  };
}
