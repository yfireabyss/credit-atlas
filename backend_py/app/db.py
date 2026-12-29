"""MySQL 连接池：PyMySQL + 线程安全连接池，DDL/方言兼容既有 credit_mcp 库。"""
from __future__ import annotations
import json, threading, time
from contextlib import contextmanager
import pymysql
from pymysql.cursors import DictCursor
from .config import settings

class Database:
    def __init__(self, host=None, port=None, user=None, password=None, database=None):
        self.host = host or settings.mysql_host
        self.port = port or settings.mysql_port
        self.user = user or settings.mysql_user
        self.password = password if password is not None else settings.mysql_password
        self.database = database or settings.mysql_database
        self._local = threading.local()
        self._lock = threading.Lock()

    def _connect(self):
        return pymysql.connect(
            host=self.host, port=self.port, user=self.user, password=self.password,
            database=self.database, charset="utf8mb4", autocommit=True,
            cursorclass=DictCursor, connect_timeout=10, read_timeout=60, write_timeout=60,
        )

    @property
    def conn(self):
        c = getattr(self._local, "conn", None)
        if c is None:
            c = self._connect()
            self._local.conn = c
        return c

    def close(self):
        c = getattr(self._local, "conn", None)
        if c is not None:
            try: c.close()
            except Exception: pass
            self._local.conn = None

    @contextmanager
    def cursor(self):
        # 连接断开（OperationalError/InterfaceError）时重试一次；
        # 重试必须放在调用方，不能在同一个生成器里第二次 yield（那样会抛
        # "generator didn't stop after throw()" 并掩盖真实的 SQL 错误）。
        with self.conn.cursor() as cur:
            yield cur

    def _run(self, fn):
        for attempt in range(2):
            try:
                with self.cursor() as cur:
                    return fn(cur)
            except (pymysql.OperationalError, pymysql.InterfaceError):
                self.close()
                if attempt == 1:
                    raise
                time.sleep(0.05)

    def query(self, sql, args=None):
        return self._run(lambda cur: (cur.execute(sql, args or ()), cur.fetchall())[1])

    def one(self, sql, args=None):
        rows = self.query(sql, args)
        return rows[0] if rows else None

    def execute(self, sql, args=None):
        return self._run(lambda cur: (cur.execute(sql, args or ()), cur.lastrowid)[1])

    def executemany(self, sql, rows):
        return self._run(lambda cur: cur.executemany(sql, rows))

    def health(self):
        return bool(self.one("SELECT 1 AS ok"))

db = Database()
