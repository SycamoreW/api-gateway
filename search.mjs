import { requestViaProxy, resolveKeyProxy } from './key-proxy.mjs';

const defaults = {
  method: 'POST', path: '/search', auth: 'bearer', header: 'X-API-Key',
  query: 'query', limit: 'limit', template: '', results: 'results',
  title: 'title', url: 'url', snippet: 'snippet', date: '',
};
const preset = (id, label, base, options = {}) => ({
  value: `search-${id}`, label, base, path: options.path || defaults.path,
  protocol: { ...defaults, ...options },
});
export const searchPresets = [
  preset('context', 'Context.dev', 'https://api.context.dev/v1', { snippet: 'description', date: 'published_at' }),
  preset('deepseek', 'DeepSeek', 'https://api.deepseek.com/v1', { path: '/tools/search', limit: 'count' }),
  preset('you', 'You.com', 'https://ydc-index.io/v1', { auth: 'header', limit: 'count', results: 'results.web', snippet: 'snippets', date: 'page_age' }),
  preset('tavily', 'Tavily', 'https://api.tavily.com', { limit: 'max_results', snippet: 'content' }),
  preset('exa', 'Exa', 'https://api.exa.ai', { auth: 'header', limit: 'numResults', snippet: 'highlights', date: 'publishedDate', template: '{"query":"{{query}}","numResults":"{{limit}}","contents":{"highlights":true}}' }),
  preset('brave', 'Brave', 'https://api.search.brave.com/res/v1', { method: 'GET', path: '/web/search', auth: 'header', header: 'X-Subscription-Token', query: 'q', limit: 'count', results: 'web.results', snippet: 'description', date: 'page_age' }),
  preset('serper', 'Serper', 'https://google.serper.dev', { auth: 'header', query: 'q', limit: 'num', results: 'organic', url: 'link', date: 'date' }),
  preset('bocha', 'Bocha 博查', 'https://api.bochaai.com/v1', { path: '/web-search', limit: 'count', results: 'data.webPages.value', title: 'name', date: 'datePublished' }),
  preset('json', '自定义 JSON', ''),
];
const presets = new Map(searchPresets.map(p => [p.value, p.protocol]));
export const isSearch = ch => presets.has(ch.format);
export const acceptsNoKey = ch => ch.search_protocol?.auth === 'none' || (ch.format === 'search-context' && (!ch.search_protocol?.auth || ch.search_protocol.auth === 'bearer'));
const invalid = message => { throw Object.assign(new Error(message), { status: 400 }); };
const reserved = new Set(['__proto__','constructor','prototype']);
const field = x => /^[\w-]{1,80}$/.test(x) && !reserved.has(x);
function walkTemplate(value, query, limit, depth = 0) {
  if (depth > 12) invalid('请求模板嵌套过深');
  if (typeof value === 'string') {
    if (value === '{{limit}}') return limit;
    return value.replace(/\{\{(query|limit)\}\}/g, (_, k) => k === 'query' ? query : String(limit));
  }
  if (Array.isArray(value)) return value.map(v => walkTemplate(v, query, limit, depth+1));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => {
    if (reserved.has(k)) invalid('请求模板字段无效');
    return [k, walkTemplate(v, query, limit, depth+1)];
  }));
  return value;
}
export function searchConfig(ch) {
  if (!isSearch(ch)) invalid('未知搜索预设');
  const p = { ...presets.get(ch.format) };
  for (const key of Object.keys(p)) {
    const value = ch.search_protocol?.[key] ?? p[key];
    if (typeof value !== 'string' || value.length > (key === 'template' ? 8192 : 240)) invalid(`配置字段无效：${key}`);
    p[key] = value.trim();
  }
  let base;
  try { base = new URL(ch.base_url); } catch { invalid('请填写有效的 API 地址'); }
  if (!['https:','http:'].includes(base.protocol) || base.username || base.password || /[?#\\]/.test(ch.base_url)) invalid('API 地址仅允许 HTTP(S)，不含凭据、查询参数或片段');
  if (!/^\/(?!\/)[^?#\\\s]*$/.test(p.path) || /(?:^|\/)\.\.(?:\/|$)/.test(p.path)) invalid('请求路径须以单个 / 开头，不含查询参数');
  if (!['POST','GET'].includes(p.method) || !['bearer','header','none'].includes(p.auth)) invalid('请求方式或鉴权方式无效');
  if (p.auth === 'header' && (!/^[a-z][a-z0-9_-]{0,79}$/i.test(p.header) || /^(host|connection|transfer-encoding|content-length|content-type|accept|upgrade|expect|proxy-.*|forwarded|x-forwarded-.*|te|trailer)$/i.test(p.header))) invalid('鉴权 Header 名称无效');
  for (const key of ['results','title','url','snippet','date']) {
    if (p[key] && !p[key].split('.').every(field)) invalid(`字段路径无效：${key}`);
  }
  if (!p.title || !p.url) invalid('请填写标题与链接字段');
  if (!p.template) {
    if (!field(p.query) || (p.limit && (!field(p.limit) || p.query === p.limit))) invalid('关键词与数量字段必须有效且不同');
  } else {
    let parsed;
    try { parsed = JSON.parse(p.template); } catch { invalid('请求模板必须是有效 JSON，变量需放在双引号内'); }
    if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object' || !JSON.stringify(parsed).includes('{{query}}')) invalid('请求模板须为包含 {{query}} 的 JSON 对象');
    const sample = walkTemplate(parsed, 'test', 3);
    if (JSON.stringify(sample) === JSON.stringify(walkTemplate(parsed, 'different', 3))) invalid('请把 {{query}} 放在模板的值中');
    if (p.method === 'GET' && Object.values(sample).some(v => v === null || typeof v === 'object')) invalid('GET 模板只支持单层参数');
  }
  return p;
}
function read(obj, path) {
  if (!path) return obj;
  for (const part of path.split('.')) {
    if (!obj || typeof obj !== 'object' || !Object.hasOwn(obj, part)) return undefined;
    obj = obj[part];
  }
  return obj;
}
const text = v => typeof v === 'string' ? v : Array.isArray(v) ? v.filter(x => typeof x === 'string').join(' ') : '';
export async function searchUpstream(ch, selected, query, limit, p = searchConfig(ch)) {
  const params = p.template ? walkTemplate(JSON.parse(p.template), query, limit) : { [p.query]: query, ...(p.limit ? { [p.limit]: limit } : {}) };
  const url = new URL(ch.base_url.trim().replace(/\/+$/, '') + p.path);
  const headers = { accept: 'application/json' };
  if (!selected.key && !acceptsNoKey(ch)) invalid('请填写上游 Key');
  if (selected.key && p.auth === 'bearer') headers.authorization = `Bearer ${selected.key}`;
  if (selected.key && p.auth === 'header') headers[p.header] = selected.key;
  if (p.method === 'GET') url.search = new URLSearchParams(params).toString();
  else headers['content-type'] = 'application/json';
  const response = await requestViaProxy(url.href, { method: p.method, headers, body: p.method === 'POST' ? params : undefined,
    proxyUrl: resolveKeyProxy(ch, selected.fingerprint, selected.key), timeoutMs: 60000, maxBytes: 4194304 });
  if (!response.ok) throw Object.assign(new Error(`Upstream search HTTP ${response.status}`), { status: response.status >= 400 ? response.status : 502 });
  const data = await response.json();
  const fallback = !ch.search_protocol || ch.format === 'search-json' && p.results === 'results';
  let rows = read(data, p.results);
  if (!Array.isArray(rows) && fallback) rows = data?.results?.web ?? data?.results ?? data?.data ?? data;
  if (!Array.isArray(rows)) throw Object.assign(new Error('搜索响应中未找到结果数组，请检查结果路径'), { status: 502 });
  const results = rows.slice(0,limit).map(r => {
    const date = text(p.date && read(r,p.date)) || (fallback ? text(r?.published_at || r?.page_age) : '');
    return { title: text(read(r,p.title)).slice(0,1000), url: (text(read(r,p.url)) || (fallback ? text(r?.link) : '')).slice(0,4096),
      snippet: (text(p.snippet && read(r,p.snippet)) || ((fallback || p.snippet === presets.get(ch.format).snippet) && p.snippet ? text(r?.snippet || r?.snippets || r?.description || r?.content) : '')).slice(0,3000),
      ...(date ? { published_at: date.slice(0,120) } : {}) };
  });
  if (results.length && !results.some(r => r.url || r.title)) throw Object.assign(new Error('结果缺少标题和链接，请检查字段映射'), { status: 502 });
  return results;
}
