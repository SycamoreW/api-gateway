import http from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { searchPresets, searchConfig, searchUpstream } from './search.mjs';

let hit, answer;
const server = http.createServer(async (req,res) => {
  let raw=''; for await(const chunk of req) raw+=chunk;
  const url=new URL(req.url,'http://localhost');
  hit={method:req.method,path:url.pathname,headers:req.headers,params:raw?JSON.parse(raw):Object.fromEntries(url.searchParams)};
  res.end(JSON.stringify(answer));
});
server.listen(0,'127.0.0.1'); await once(server,'listening');
const base_url=`http://127.0.0.1:${server.address().port}/v1`;
const q='中文 "hello" & ? {{limit}}';
const secret={key:'mock-secret'};
const row={title:'test',url:'https://example.org',description:'summary',snippet:'summary'};
const fixtures=[
  ['context','/search','limit',{results:[row]}],
  ['deepseek','/tools/search','count',{results:[row]}],
  ['you','/search','count',{results:{web:[{...row,snippets:['summary']}] }},'x-api-key'],
  ['tavily','/search','max_results',{results:[{...row,content:'summary'}]}],
  ['exa','/search','numResults',{results:[{...row,highlights:['summary']}]},'x-api-key'],
  ['brave','/web/search','count',{web:{results:[row]}},'x-subscription-token'],
  ['serper','/search','num',{organic:[{link:row.url,title:'test',snippet:'summary'}]},'x-api-key'],
  ['bocha','/web-search','count',{data:{webPages:{value:[{...row,name:'test'}]}}}],
  ['json','/search','limit',{results:[row]}],
];
try {
  assert.equal(searchPresets.length,fixtures.length);
  for (const [id,path,limit,data,header] of fixtures) {
    const ch={format:`search-${id}`,base_url}; ch.search_protocol=searchConfig(ch);
    answer=data;
    const [item]=await searchUpstream(ch,secret,q,3);
    assert.deepEqual(item,{title:'test',url:row.url,snippet:'summary'});
    assert.equal(hit.path,'/v1'+path);assert.equal(hit.method,id==='brave'?'GET':'POST');
    assert.equal(hit.params[limit],id==='brave'?'3':3);
    assert.equal(hit.params[['brave','serper'].includes(id)?'q':'query'],q);
    assert.equal(hit.headers[header||'authorization'],header?secret.key:`Bearer ${secret.key}`);
    if (header) assert.equal(hit.headers.authorization,undefined);
  }
  const p={auth:'none',template:'{"nested":{"text":"{{query}}","n":"{{limit}}"}}',path:'/find',results:'data.items',title:'name',url:'page.url',snippet:'highlights'};
  const custom={format:'search-json',base_url,search_protocol:p};
  answer={data:{items:[{name:'title',page:{url:row.url},highlights:['a','b']}]}};
  assert.deepEqual(await searchUpstream(custom,{},q,2),[{title:'title',url:row.url,snippet:'a b'}]);
  assert.deepEqual(hit.params,{nested:{text:q,n:2}});assert.equal(hit.headers.authorization,undefined);
  for (const changes of [{method:'GET'},{auth:'header',header:'Host'},{path:'//example.org'},{template:'not JSON'},{template:'{"x":1}'},{results:'__proto__.data'}]) {
    assert.throws(()=>searchConfig({...custom,search_protocol:{...p,...changes}}));
  }
  console.log('PASS: 9 presets, custom nested fields, GET encoding, template types and validation');
} finally {server.close();}
