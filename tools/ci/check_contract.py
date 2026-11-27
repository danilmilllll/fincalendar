#!/usr/bin/env python3
"""Контракт сервиса календаря: docs/tech/openapi.yaml — валидный OpenAPI 3.0, примеры и демо-данные — по схемам.

Запуск из корня репозитория (так же его вызывают CI и npm run ci:local):
    python -X utf8 tools/ci/check_contract.py

Нужны пакеты openapi-spec-validator и PyYAML — те же версии, что ставит CI (ci.yml, задание contract):
    python -m pip install "openapi-spec-validator==0.9.0" "PyYAML==6.0.4"

Что проверяется:
  1. Документ — валидный OpenAPI 3.0 (openapi-spec-validator, как python -m openapi_spec_validator).
  2. Каждый пример запроса и ответа (example и examples, в том числе по ссылке на components/examples)
     соответствует схеме своего тела.
  3. Демо-данные MVP data/mock-bank-api.json соответствуют схеме BankDataSnapshot: формат среза данных
     сервиса совпадает с демо-набором приложения.
Код возврата 1 — есть ошибка или примеров меньше 10 (значит, проверка что-то пропустила).
"""
import json
import os
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
SPEC = ROOT / 'docs' / 'tech' / 'openapi.yaml'
MOCK = ROOT / 'data' / 'mock-bank-api.json'
REL_SPEC = 'docs/tech/openapi.yaml'
IN_CI = bool(os.environ.get('GITHUB_ACTIONS'))

try:
    import yaml
    from jsonschema import FormatChecker
    from openapi_schema_validator import OAS30Validator
    from openapi_spec_validator import OpenAPIV30SpecValidator, validate
except ImportError as exc:  # пакетов нет — понятное сообщение вместо трассировки
    print(f'нет пакета для проверки контракта ({exc.name}): python -m pip install "openapi-spec-validator==0.9.0" "PyYAML==6.0.4"')
    sys.exit(3)


def error(where, msg):
    print(f'::error file={REL_SPEC}::{where}: {msg}' if IN_CI else f'ошибка: {where}: {msg}')


def main():
    spec = yaml.safe_load(SPEC.read_text(encoding='utf-8'))
    try:
        validate(spec, base_uri=SPEC.as_uri(), cls=OpenAPIV30SpecValidator)
    except Exception as exc:  # noqa: BLE001 — любая ошибка валидатора — провал проверки
        error('документ OpenAPI', str(exc)[:500])
        return 1
    ops = [(m, p) for p, item in spec['paths'].items() for m in item if m in ('get', 'put', 'post', 'patch', 'delete')]
    comps = spec.get('components', {})
    print(f'{REL_SPEC}: валидный OpenAPI {spec.get("openapi")} — операций {len(ops)}, схем {len(comps.get("schemas", {}))}')

    failed, checked = [], 0

    def deref(node):
        while isinstance(node, dict) and '$ref' in node:
            section, name = node['$ref'].split('/')[-2:]
            node = comps[section][name]
        return node

    def check(instance, schema, where):
        nonlocal checked
        checked += 1
        root = dict(deref(schema), components=comps)
        errors = sorted(OAS30Validator(root, format_checker=FormatChecker()).iter_errors(instance), key=lambda e: list(e.path))
        for e in errors[:5]:
            path = '/'.join(str(x) for x in e.path) or '(корень)'
            error(where, f'{path}: {e.message[:300]}')
        if errors:
            failed.append(where)

    def media_examples(media, where):
        if 'schema' not in media:
            return
        if 'example' in media:
            check(media['example'], media['schema'], where)
        for name, ex in (media.get('examples') or {}).items():
            ex = deref(ex)
            if 'value' in ex:
                check(ex['value'], media['schema'], f'{where}, пример «{name}»')

    for path, item in spec['paths'].items():
        for method, op in item.items():
            if method not in ('get', 'put', 'post', 'patch', 'delete'):
                continue
            title = f'{method.upper()} {path}'
            body = deref(op.get('requestBody', {}))
            for media in (body.get('content') or {}).values():
                media_examples(media, f'{title} — запрос')
            for code, resp in (op.get('responses') or {}).items():
                for media in (deref(resp).get('content') or {}).values():
                    media_examples(media, f'{title} — ответ {code}')

    mock = json.loads(MOCK.read_text(encoding='utf-8'))
    check(mock, {'$ref': '#/components/schemas/BankDataSnapshot'}, 'data/mock-bank-api.json')

    print(f'Проверено примеров и наборов данных: {checked}, с ошибками: {len(failed)}')
    if checked < 10:
        error('примеры', f'слишком мало примеров для проверки ({checked})')
        return 1
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
