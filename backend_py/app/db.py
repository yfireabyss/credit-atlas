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
        for attempt in range(2):
            try:
                with self.conn.cursor() as cur:
                    yield cur
                return
            except (pymysql.OperationalError, pymysql.InterfaceError):
                self.close()
                if attempt == 1: raise
                time.sleep(0.05)

    def query(self, sql, args=None):
        with self.cursor() as cur:
            cur.execute(sql, args or ())
            return cur.fetchall()

    def one(self, sql, args=None):
        rows = self.query(sql, args)
        return rows[0] if rows else None

    def execute(self, sql, args=None):
        with self.cursor() as cur:
            cur.execute(sql, args or ())
            return cur.lastrowid

    def executemany(self, sql, rows):
        with self.cursor() as cur:
            return cur.executemany(sql, rows)

    def health(self):
        return bool(self.one("SELECT 1 AS ok"))

db = Database()
