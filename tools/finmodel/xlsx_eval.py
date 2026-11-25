# -*- coding: utf-8 -*-
"""Небольшой вычислитель формул Excel для проверки finmodel.xlsx.

Поддерживает то, что используется в книге: арифметику с приоритетами Excel
(унарный минус сильнее степени), сравнения, ссылки и диапазоны на других
листах, функции SUM, SUMPRODUCT, MIN, MAX, AVERAGE, IF, IFERROR, AND, OR, NOT,
ROUND, ROUNDUP, ROUNDDOWN, ABS, INT, PMT, INDEX, CHOOSE.
"""
import math
import re
import sys
import threading

from openpyxl import load_workbook
from openpyxl.utils import column_index_from_string, get_column_letter


class XlError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code

    def __repr__(self):
        return self.code


TOKEN_RE = re.compile(r"""
    (?P<ws>\s+)
  | (?P<str>"(?:[^"]|"")*")
  | (?P<sref>(?:'(?:[^']|'')+'|[A-Za-z_Ѐ-ӿ][\wЀ-ӿ.]*)!\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?)
  | (?P<func>[A-Z][A-Z0-9.]*(?=\())
  | (?P<ref>\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?)
  | (?P<num>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)
  | (?P<bool>TRUE|FALSE)
  | (?P<op><>|<=|>=|[-+*/^&=<>(),%])
""", re.VERBOSE)

CELL_RE = re.compile(r"\$?([A-Z]{1,3})\$?(\d+)")


def tokenize(s):
    pos = 0
    out = []
    while pos < len(s):
        m = TOKEN_RE.match(s, pos)
        if not m:
            raise ValueError("cannot tokenize at %d: %r" % (pos, s[pos:pos + 20]))
        pos = m.end()
        kind = m.lastgroup
        if kind == "ws":
            continue
        out.append((kind, m.group(kind)))
    return out


def split_ref(text, default_sheet):
    if "!" in text:
        sheet, addr = text.rsplit("!", 1)
        if sheet.startswith("'"):
            sheet = sheet[1:-1].replace("''", "'")
    else:
        sheet, addr = default_sheet, text
    parts = addr.split(":")
    cells = []
    for p in parts:
        m = CELL_RE.fullmatch(p)
        cells.append((column_index_from_string(m.group(1)), int(m.group(2))))
    if len(cells) == 1:
        return ("ref", sheet, cells[0][0], cells[0][1])
    (c1, r1), (c2, r2) = cells
    return ("range", sheet, min(c1, c2), min(r1, r2), max(c1, c2), max(r1, r2))


class Parser:
    def __init__(self, tokens, sheet):
        self.t = tokens
        self.i = 0
        self.sheet = sheet

    def peek(self):
        return self.t[self.i] if self.i < len(self.t) else (None, None)

    def take(self, val=None):
        tok = self.peek()
        if val is not None and tok[1] != val:
            raise ValueError("expected %r, got %r" % (val, tok))
        self.i += 1
        return tok

    def parse(self):
        node = self.comparison()
        if self.i != len(self.t):
            raise ValueError("trailing tokens: %r" % (self.t[self.i:],))
        return node

    def comparison(self):
        node = self.concat()
        while self.peek()[0] == "op" and self.peek()[1] in ("=", "<>", "<", ">", "<=", ">="):
            op = self.take()[1]
            node = ("bin", op, node, self.concat())
        return node

    def concat(self):
        node = self.additive()
        while self.peek() == ("op", "&"):
            self.take()
            node = ("bin", "&", node, self.additive())
        return node

    def additive(self):
        node = self.term()
        while self.peek()[0] == "op" and self.peek()[1] in ("+", "-"):
            op = self.take()[1]
            node = ("bin", op, node, self.term())
        return node

    def term(self):
        node = self.power()
        while self.peek()[0] == "op" and self.peek()[1] in ("*", "/"):
            op = self.take()[1]
            node = ("bin", op, node, self.power())
        return node

    def power(self):
        node = self.unary()
        while self.peek() == ("op", "^"):
            self.take()
            node = ("bin", "^", node, self.unary())
        return node

    def unary(self):
        tok = self.peek()
        if tok == ("op", "-"):
            self.take()
            return ("neg", self.unary())
        if tok == ("op", "+"):
            self.take()
            return self.unary()
        node = self.primary()
        while self.peek() == ("op", "%"):
            self.take()
            node = ("bin", "/", node, ("num", 100.0))
        return node

    def primary(self):
        kind, val = self.take()
        if kind == "num":
            return ("num", float(val))
        if kind == "str":
            return ("str", val[1:-1].replace('""', '"'))
        if kind == "bool":
            return ("bool", val == "TRUE")
        if kind in ("ref", "sref"):
            return split_ref(val, self.sheet)
        if kind == "func":
            self.take("(")
            args = []
            if self.peek() != ("op", ")"):
                while True:
                    args.append(self.comparison())
                    if self.peek() == ("op", ","):
                        self.take()
                        continue
                    break
            self.take(")")
            return ("func", val, args)
        if (kind, val) == ("op", "("):
            node = self.comparison()
            self.take(")")
            return node
        raise ValueError("unexpected token %r" % ((kind, val),))


def num(x):
    if isinstance(x, XlError):
        raise x
    if x is None:
        return 0.0
    if isinstance(x, bool):
        return 1.0 if x else 0.0
    if isinstance(x, (int, float)):
        return float(x)
    raise XlError("#VALUE!")


def flatten(vals):
    for v in vals:
        if isinstance(v, list):
            for row in v:
                for x in row:
                    yield x, True
        else:
            yield v, False


def numbers(args):
    out = []
    for x, from_range in flatten(args):
        if isinstance(x, XlError):
            raise x
        if from_range:
            if isinstance(x, (int, float)) and not isinstance(x, bool):
                out.append(float(x))
        else:
            out.append(num(x))
    return out


def roundup(x, n):
    f = 10 ** n
    return math.copysign(math.ceil(abs(x) * f - 1e-9) / f, x)


def rounddown(x, n):
    f = 10 ** n
    return math.copysign(math.floor(abs(x) * f + 1e-9) / f, x)


def xround(x, n):
    f = 10 ** n
    return math.copysign(math.floor(abs(x) * f + 0.5) / f, x)


class Workbook:
    def __init__(self, path):
        self.wb = load_workbook(path, data_only=False)
        self.cache = {}
        self.ast = {}

    def raw(self, sheet, col, row):
        return self.wb[sheet].cell(row=row, column=col).value

    def value(self, sheet, col, row):
        key = (sheet, col, row)
        if key in self.cache:
            v = self.cache[key]
        else:
            raw = self.raw(sheet, col, row)
            if isinstance(raw, str) and raw.startswith("="):
                try:
                    node = self.ast.get(key)
                    if node is None:
                        node = Parser(tokenize(raw[1:]), sheet).parse()
                        self.ast[key] = node
                    v = self.ev(node)
                    if isinstance(v, list):
                        v = v[0][0]
                except XlError as e:
                    v = e
                except RecursionError:
                    raise
                except Exception as e:  # noqa: BLE001
                    raise RuntimeError("%s!%s%d: %s — %s" % (sheet, get_column_letter(col), row, raw, e))
            else:
                v = raw
            self.cache[key] = v
        return v

    def ev(self, n):
        kind = n[0]
        if kind in ("num", "str", "bool"):
            return n[1]
        if kind == "ref":
            v = self.value(n[1], n[2], n[3])
            return v
        if kind == "range":
            _, sh, c1, r1, c2, r2 = n
            return [[self.value(sh, c, r) for c in range(c1, c2 + 1)] for r in range(r1, r2 + 1)]
        if kind == "neg":
            return -num(self.scalar(n[1]))
        if kind == "bin":
            return self.binop(n[1], n[2], n[3])
        if kind == "func":
            return self.func(n[1], n[2])
        raise ValueError(n)

    def scalar(self, node):
        v = self.ev(node)
        if isinstance(v, list):
            if len(v) == 1 and len(v[0]) == 1:
                v = v[0][0]
            else:
                raise XlError("#VALUE!")
        if isinstance(v, XlError):
            raise v
        return v

    def binop(self, op, a, b):
        x = self.scalar(a)
        y = self.scalar(b)
        if op == "&":
            return ("" if x is None else str(x)) + ("" if y is None else str(y))
        if op in ("=", "<>", "<", ">", "<=", ">="):
            if isinstance(x, str) or isinstance(y, str):
                x = "" if x is None else x
                y = "" if y is None else y
                if op == "=":
                    return x == y
                if op == "<>":
                    return x != y
                raise XlError("#VALUE!")
            x, y = num(x), num(y)
            return {"=": x == y, "<>": x != y, "<": x < y, ">": x > y, "<=": x <= y, ">=": x >= y}[op]
        x, y = num(x), num(y)
        if op == "+":
            return x + y
        if op == "-":
            return x - y
        if op == "*":
            return x * y
        if op == "/":
            if y == 0:
                raise XlError("#DIV/0!")
            return x / y
        if op == "^":
            try:
                r = x ** y
            except ZeroDivisionError:
                raise XlError("#DIV/0!")
            if isinstance(r, complex):
                raise XlError("#NUM!")
            return r
        raise ValueError(op)

    def func(self, name, args):
        if name == "IF":
            cond = self.scalar(args[0])
            if num(cond) != 0:
                return self.scalar(args[1]) if len(args) > 1 else True
            return self.scalar(args[2]) if len(args) > 2 else False
        if name == "IFERROR":
            try:
                return self.scalar(args[0])
            except XlError:
                return self.scalar(args[1])
        vals = [self.ev(a) for a in args]
        for v in vals:
            if isinstance(v, XlError):
                raise v
        if name == "SUM":
            return sum(numbers(vals))
        if name == "AVERAGE":
            xs = numbers(vals)
            if not xs:
                raise XlError("#DIV/0!")
            return sum(xs) / len(xs)
        if name == "MIN":
            xs = numbers(vals)
            return min(xs) if xs else 0.0
        if name == "MAX":
            xs = numbers(vals)
            return max(xs) if xs else 0.0
        if name == "SUMPRODUCT":
            arrs = []
            for v in vals:
                if not isinstance(v, list):
                    v = [[v]]
                arrs.append([x for row in v for x in row])
            n = len(arrs[0])
            if any(len(a) != n for a in arrs):
                raise XlError("#VALUE!")
            total = 0.0
            for i in range(n):
                p = 1.0
                for a in arrs:
                    x = a[i]
                    if isinstance(x, XlError):
                        raise x
                    p *= float(x) if isinstance(x, (int, float)) and not isinstance(x, bool) else 0.0
                total += p
            return total
        if name == "AND":
            return all(num(x) != 0 for x, _ in flatten(vals))
        if name == "OR":
            return any(num(x) != 0 for x, _ in flatten(vals))
        if name == "NOT":
            return not num(self.first(vals[0]))
        if name == "ABS":
            return abs(num(self.first(vals[0])))
        if name == "INT":
            return float(math.floor(num(self.first(vals[0]))))
        if name == "NORMSDIST":
            # Стандартное нормальное распределение (функция распределения), как NORMSDIST в Excel.
            x = num(self.first(vals[0]))
            return 0.5 * (1 + math.erf(x / math.sqrt(2)))
        if name in ("ROUND", "ROUNDUP", "ROUNDDOWN"):
            x = num(self.first(vals[0]))
            d = int(num(self.first(vals[1]))) if len(vals) > 1 else 0
            return {"ROUND": xround, "ROUNDUP": roundup, "ROUNDDOWN": rounddown}[name](x, d)
        if name == "PMT":
            rate = num(self.first(vals[0]))
            nper = num(self.first(vals[1]))
            pv = num(self.first(vals[2]))
            fv = num(self.first(vals[3])) if len(vals) > 3 else 0.0
            typ = num(self.first(vals[4])) if len(vals) > 4 else 0.0
            if rate == 0:
                return -(pv + fv) / nper
            q = (1 + rate) ** nper
            return -(rate * (pv * q + fv)) / ((1 + rate * typ) * (q - 1))
        if name == "INDEX":
            arr = vals[0]
            if not isinstance(arr, list):
                arr = [[arr]]
            r = int(num(self.first(vals[1])))
            if len(vals) > 2:
                c = int(num(self.first(vals[2])))
            elif len(arr) == 1:
                r, c = 1, r
            else:
                c = 1
            try:
                v = arr[r - 1][c - 1]
            except IndexError:
                raise XlError("#REF!")
            if r < 1 or c < 1:
                raise XlError("#REF!")
            return v
        if name == "CHOOSE":
            i = int(num(self.first(vals[0])))
            if i < 1 or i >= len(vals):
                raise XlError("#VALUE!")
            return self.first(vals[i])
        raise ValueError("unsupported function " + name)

    @staticmethod
    def first(v):
        if isinstance(v, list):
            return v[0][0]
        return v

    def formula_cells(self):
        for ws in self.wb.worksheets:
            for row in ws.iter_rows():
                for c in row:
                    if isinstance(c.value, str) and c.value.startswith("="):
                        yield ws.title, c.column, c.row

    def evaluate_all(self):
        """Вычисляет все формулы книги; возвращает {(лист, столбец, строка): значение}."""
        out = {}
        result = {}

        def work():
            try:
                for key in self.formula_cells():
                    out[key] = self.value(*key)
            except BaseException as e:  # noqa: BLE001
                result["error"] = e
        old = sys.getrecursionlimit()
        sys.setrecursionlimit(200000)
        threading.stack_size(255 * 1024 * 1024)
        th = threading.Thread(target=work)
        th.start()
        th.join()
        sys.setrecursionlimit(old)
        if "error" in result:
            raise result["error"]
        return out
