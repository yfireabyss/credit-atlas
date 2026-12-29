// 音频能力（TTS / ASR）：经 t430 上的 comfyfleet serv 队列，调度 r9000p（4060）的 ComfyUI 工作流。
// 鉴权：comfyfleet 的 X-CF-Token；POST /api/queue-tasks 另需用 mcp 签名密钥对请求体做 HMAC-SHA256。
import crypto from 'node:crypto';
import fs from 'node:fs';

const DEFAULT_BASE_URL = process.env.COMFYFLEET_URL || 'http://host.docker.internal:18327';
const DEFAULT_TOKEN_FILE = '/app/data/comfyfleet-token';
const DEFAULT_SIGN_FILE = '/app/data/comfyfleet-sign-key';

export class AudioError extends Error {
  constructor(status, message, code = 'audio_error') {
    super(message);
    this.name = 'AudioError';
    this.status = status;
    this.code = code;
  }
}

function readTrim(file) {
  try { return fs.readFileSync(file, 'utf8').trim(); } catch { return ''; }
}

function cfg() {
  return {
    baseUrl: String(process.env.COMFYFLEET_URL || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    token: readTrim(process.env.COMFYFLEET_TOKEN_FILE || DEFAULT_TOKEN_FILE),
    signKey: readTrim(process.env.COMFYFLEET_SIGN_KEY_FILE || DEFAULT_SIGN_FILE),
  };
}

export function audioConfigured() {
  const c = cfg();
  return Boolean(c.baseUrl && c.token);
}

async function cf(pathname, { method = 'GET', body = null, sign = false, timeoutMs = 30000 } = {}) {
  const c = cfg();
  if (!c.baseUrl || !c.token) throw new AudioError(503, 'comfyfleet 音频上游未配置', 'audio_not_configured');
  const headers = { 'x-cf-token': c.token };
  let payload = body;
  if (sign) {
    if (!c.signKey) throw new AudioError(503, 'comfyfleet 签名密钥未配置', 'audio_not_configured');
    const raw = Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body || {});
    payload = raw;
    headers['content-type'] = 'application/json';
    headers['x-cf-mcp-sign'] = crypto.createHmac('sha256', c.signKey).update(raw).digest('hex');
  } else if (body && !Buffer.isBuffer(body) && typeof body !== 'string') {
    payload = JSON.stringify(body);
    headers['content-type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(c.baseUrl + pathname, { method, headers, body: payload, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) {
    throw new AudioError(502, `comfyfleet 请求失败：${e?.message || e}`, 'audio_upstream_error');
  }
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON */ }
  if (!res.ok) {
    const msg = json?.error || `HTTP ${res.status}`;
    throw new AudioError(res.status === 400 ? 400 : 502, `comfyfleet 错误：${String(msg).slice(0, 300)}`, 'audio_upstream_error');
  }
  return { res, text, json };
}

async function submitWorkflow({ workflow, taskKind, title }) {
  const body = { prompt: workflow, task_kind: taskKind, target_instance: '4060', title, message: '' };
  const { json } = await cf('/api/queue-tasks', { method: 'POST', body, sign: true, timeoutMs: 60000 });
  if (!json?.ok) throw new AudioError(502, `提交音频任务失败：${json?.error || '未知错误'}`, 'audio_submit_failed');
  return json;
}

async function waitTask(taskNo, { timeoutMs = 240000, intervalMs = 1500 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { json } = await cf(`/api/queue-tasks/by-no/${encodeURIComponent(taskNo)}`, { timeoutMs: 15000 });
    const st = String(json?.status || '').toLowerCase();
    if (st === 'verified' || st === 'completed' || st === 'done') return json;
    if (['failed', 'error', 'cancelled', 'withdrawn'].includes(st)) {
      throw new AudioError(502, `音频任务失败：${String(json?.error || st).slice(0, 200)}`, 'audio_task_failed');
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new AudioError(504, '音频任务超时', 'audio_timeout');
}

async function downloadArtifact(artUrl) {
  const c = cfg();
  let res;
  try {
    res = await fetch(c.baseUrl + artUrl, { headers: { 'x-cf-token': c.token }, signal: AbortSignal.timeout(60000) });
  } catch (e) {
    throw new AudioError(502, `下载音频产物失败：${e?.message || e}`, 'audio_artifact_failed');
  }
  if (!res.ok) throw new AudioError(502, `下载音频产物失败 HTTP ${res.status}`, 'audio_artifact_failed');
  const buffer = Buffer.from(await res.arrayBuffer());
  return { buffer, contentType: res.headers.get('content-type') || 'application/octet-stream' };
}

// 夏一可声纹预设（与 job MCP 的 voice="xiayike" 配方一致）：
// IndexTTS25BaseNode + 参考音频 xiayike_B.wav + seed=121 + lang=ZH + duration_factor=1.0
export const XIYAKE_PRESET = Object.freeze({ voice: 'xiayike', referenceAudio: 'xiayike_B.wav', seed: 121, lang: 'ZH', durationFactor: 1.0 });

/** 文本转语音：默认走 IndexTTS25 夏一可声纹预设（4060）；传其它 voice（如 zf_001）则走 Kokoro。返回音频字节。 */
export async function synthesizeSpeech({ input, voice, speed = 1.0 } = {}) {
  const text = String(input ?? '').trim();
  if (!text) throw new AudioError(400, '缺少 input 文本', 'invalid_request');
  if (text.length > 5000) throw new AudioError(400, 'input 文本过长（最多 5000 字）', 'invalid_request');
  const v = String(voice || XIYAKE_PRESET.voice);
  const sp = Number(speed);
  let workflow;
  if (v === XIYAKE_PRESET.voice || /^indextts/i.test(v)) {
    workflow = {
      '1': { class_type: 'LoadAudio', inputs: { audio: XIYAKE_PRESET.referenceAudio } },
      '2': { class_type: 'IndexTTS25BaseNode', inputs: {
        text,
        reference_audio: ['1', 0],
        lang: XIYAKE_PRESET.lang,
        duration_factor: Number.isFinite(sp) && speed !== undefined ? sp : XIYAKE_PRESET.durationFactor,
        seed: XIYAKE_PRESET.seed,
      } },
      '3': { class_type: 'SaveAudio', inputs: { audio: ['2', 0], filename_prefix: 'credit_tts' } },
    };
  } else {
    workflow = {
      '1': { class_type: 'SpeechKokoroTTS', inputs: { text, voice: v, speed: Number.isFinite(sp) ? sp : 1.0, filename_prefix: 'credit_tts' } },
    };
  }
  const task = await submitWorkflow({ workflow, taskKind: 'tts', title: `TTS ${text.slice(0, 24)}` });
  const taskNo = task.task_no ?? task.taskNo ?? task.number ?? task.id;
  const done = await waitTask(taskNo);
  const arts = Array.isArray(done.artifacts) ? done.artifacts : [];
  const art = arts.find((a) => /\.(wav|flac|mp3|ogg|opus)$/i.test(String(a.name || a.filename || ''))) || arts[0];
  if (!art?.url) throw new AudioError(502, '音频任务没有产物', 'audio_no_artifact');
  const { buffer, contentType } = await downloadArtifact(art.url);
  const filename = String(art.filename || art.name || 'speech.wav');
  // comfyfleet 的产物下载可能不带具体 Content-Type（application/octet-stream），按扩展名补齐
  let ctype = contentType;
  if (!ctype || /octet-stream/i.test(ctype)) {
    const ext = (filename.split('.').pop() || '').toLowerCase();
    ctype = ext === 'wav' ? 'audio/wav' : ext === 'flac' ? 'audio/flac' : ext === 'mp3' ? 'audio/mpeg' : ext === 'ogg' ? 'audio/ogg' : ext === 'opus' ? 'audio/opus' : 'audio/wav';
  }
  return { buffer, contentType: ctype, filename, taskNo };
}

/** 语音转文本：上传音频到 comfyfleet 素材库 → LoadAudio + SpeechSenseVoiceASR（4060）。返回文本。 */
export async function transcribeAudio({ audio, filename = 'audio.wav', language = 'zh' } = {}) {
  if (!audio || !audio.length) throw new AudioError(400, '缺少音频数据', 'invalid_request');
  const safe = String(filename || 'audio.wav').replace(/[^\w.\-\u4e00-\u9fff]+/g, '_').slice(-80) || 'audio.wav';
  const name = `credit_asr_${Date.now()}_${safe}`;
  const md5 = crypto.createHash('md5').update(audio).digest('hex');
  const up = await cf(`/api/inputs?name=${encodeURIComponent(name)}&md5=${md5}`, { method: 'POST', body: audio, timeoutMs: 120000 });
  const storedName = up.json?.name || name;
  const lang = ['auto', 'zh', 'en', 'yue', 'ja', 'ko'].includes(String(language)) ? String(language) : 'zh';
  const workflow = {
    '1': { class_type: 'LoadAudio', inputs: { audio: storedName } },
    '2': { class_type: 'SpeechSenseVoiceASR', inputs: { audio: ['1', 0], language: lang, use_itn: true, filename_prefix: 'credit_asr' } },
  };
  const task = await submitWorkflow({ workflow, taskKind: 'asr', title: `ASR ${safe.slice(0, 32)}` });
  const taskNo = task.task_no ?? task.taskNo ?? task.number ?? task.id;
  const done = await waitTask(taskNo);
  const arts = Array.isArray(done.artifacts) ? done.artifacts : [];
  if (!arts.length) throw new AudioError(502, 'ASR 任务没有产物', 'audio_no_artifact');
  const art = arts.find((a) => /\.(txt|json|srt)$/i.test(String(a.name || a.filename || ''))) || arts[0];
  const { buffer } = await downloadArtifact(art.url);
  let text = buffer.toString('utf8');
  if (/\.json$/i.test(String(art.name || art.filename || ''))) {
    try {
      const j = JSON.parse(text);
      text = String(j.text ?? j.transcript ?? j.result ?? text);
    } catch { /* 保留原文 */ }
  }
  return { text: text.trim(), taskNo, artifacts: arts };
}

/** 解析 multipart/form-data，返回 { fields, files: { 字段名: { filename, data } } }。 */
export function parseMultipart(buffer, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(String(contentType || ''));
  if (!m) return null;
  const boundary = Buffer.from(`--${(m[1] || m[2]).trim()}`);
  const fields = {};
  const files = {};
  const parts = [];
  let start = buffer.indexOf(boundary);
  while (start !== -1) {
    const after = start + boundary.length;
    if (buffer[after] === 0x2d && buffer[after + 1] === 0x2d) break; // --结束
    let segStart = after;
    if (buffer[segStart] === 0x0d && buffer[segStart + 1] === 0x0a) segStart += 2;
    const next = buffer.indexOf(boundary, segStart);
    if (next === -1) break;
    let segEnd = next;
    if (buffer[segEnd - 2] === 0x0d && buffer[segEnd - 1] === 0x0a) segEnd -= 2;
    parts.push(buffer.subarray(segStart, segEnd));
    start = next;
  }
  for (const part of parts) {
    const hEnd = part.indexOf(Buffer.from('\r\n\r\n'));
    if (hEnd === -1) continue;
    const head = part.subarray(0, hEnd).toString('utf8');
    const data = part.subarray(hEnd + 4);
    const nameM = /name="([^"]*)"/i.exec(head);
    if (!nameM) continue;
    const fileM = /filename="([^"]*)"/i.exec(head);
    if (fileM) files[nameM[1]] = { filename: fileM[1] || 'audio.wav', data };
    else fields[nameM[1]] = data.toString('utf8');
  }
  return { fields, files };
}
