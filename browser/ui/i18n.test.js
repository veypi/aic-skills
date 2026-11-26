import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// 语言表契约：平台只加载 zh-CN / en-US；页面用到的每个 key 两个语言都要有值。
const langs = JSON.parse(readFileSync(new URL('./langs.json', import.meta.url), 'utf8'));
const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');

test('browser translations exist for every locale the platform loads', () => {
  assert.deepEqual(Object.keys(langs).sort(), ['en-US', 'zh-CN']);
  const keys = new Set([...html.matchAll(/\$t\('([^']+)'/g)].map(match => match[1]));
  assert.ok(keys.size > 0, '页面里应当有 $t 引用');
  for (const locale of ['zh-CN', 'en-US']) {
    const missing = [...keys].filter(key => !langs[locale]?.[key]);
    assert.deepEqual(missing, [], `${locale} 缺少翻译: ${missing.join(', ')}`);
  }
});
