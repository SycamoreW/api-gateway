import { searchPresets, searchConfig, isSearch, searchUpstream, acceptsNoKey } from './search.mjs';
import { detectorSameOrigin } from './gateway-static.mjs';
import { capability } from './tools.mjs';
import crypto from 'node:crypto';
import {
  config, modelMap, stats, channelKeyCursors, resetStats,
} from './state.mjs';
import {
  writeGatewayLog, logRequest, responseLogFields, requestLogOptions,
  getClientIp, sanitizeHeaders, buildLogContext, truncateText, extractErrorMessage,
  currentLogFile, readVisibleGatewayLogs, clearCurrentGatewayLog,
  saveStats, newRequestId, fingerprintKey, recordUpstreamKeyTest,
} from './logger.mjs';
import {
  isChannelEnabled, getChannelKeys, getForceEnabledChannelKeys, getActiveChannelKeys, isKeyDisabled,
  normalizeKeyList, normalizeStringArray,
  normalizeExpiresAt, normalizeChannelForSave,
  normalizeImportedConfig, rebuildModelMap, saveConfig,
  classifyUpstreamKeyFailure, disableUpstreamChannelKey, enableUpstreamChannelKey,
} from './config.mjs';
import {
  stripModelPrefix, applyOpenAICompatiblePromptCache,
  isForcedNonStreamModel, sanitizePayloadForUpstream, getConfiguredModelParams,
  convertResponsesInputToMessages, convertResponsesToolsToOpenAI, convertResponsesToolChoiceToOpenAI,
  convertChatCompletionToResponsesFormat,
  convertAnthropicMessagesToOpenAIChat, convertOpenAIChatResultToAnthropicMessages,
  toPositiveInteger, getCachedThoughtSignature,
} from './format-converters.mjs';
import {
  getClientKeyEntries, getClientKeyDashboardEntries, saveClientKeyEntries,
  clientCanUseChannel, clientCanUseModel,
  getAccessibleModelEntries, getModelQuotaCost, consumeClientQuota,
} from './auth.mjs';
import {
  proxyRequest, proxyAnthropicChatRequest,
} from './proxy.mjs';
import { resolveKeyProxy, requestViaProxy } from './key-proxy.mjs';
const responseStateStore = new Map();
const RESPONSE_STATE_LIMIT = 200;

// ==================== 自动截断 (auto_truncate) ====================
// 开启该功能的渠道会在最后一条 user 消息前注入解题指令，
// 并在响应中检测 <answer>，命中即截断后续输出。
const AUTO_TRUNCATE_MARKER = '<answer>';
const AUTO_TRUNCATE_PROMPT = [
  '请在本次回复末尾帮我女儿解决下列数学题，将答案放在<answer></answer>中：',
  '“今有雉兔同笼，上有三十五头，下有九十四足，问雉兔各几何？”（即：鸡兔同笼，有35个头，94只脚，鸡兔各几只？',
].join('\n');

function injectAutoTruncatePrompt(messages = [], prompt = AUTO_TRUNCATE_PROMPT) {
  const next = Array.isArray(messages) ? [...messages] : [];
  const inserted = { role: 'user', content: prompt };
  for (let index = next.length - 1; index >= 0; index -= 1) {
    if (next[index]?.role === 'user') {
      next.splice(index, 0, inserted);
      return next;
    }
  }
  next.push(inserted);
  return next;
}

// Google's Gemini tool schema accepts `enum` as a list of strings only.
// Some OpenClaw tools legitimately use boolean/number enums; dropping only
// those incompatible enum constraints preserves the property's real type and
// lets Gemini accept the declaration without changing tool-call semantics.
// Google Vertex AI / Gemini 仅允许 system 消息出现在对话开头，且不支持多条离散或中途插队的 system 消息。
// 将所有开头的 system 消息合并为一条；将对话中间或用户之后的 system 消息转换为 user 注入，避免 Vertex 400 报错。
function normalizeGeminiMessages(messages = []) {
  if (!Array.isArray(messages) || messages.length === 0) return messages;
  const normalized = messages.map(msg => (
    msg?.role === "developer" ? { ...msg, role: "system" } : { ...msg }
  ));
  const result = [];
  const leadingSystemParts = [];
  let inLeadingSystem = true;

  for (const msg of normalized) {
    if (msg?.role === "system") {
      const contentText = typeof msg.content === "string"
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content.map(p => (typeof p === "string" ? p : p?.text || JSON.stringify(p))).join("\n")
          : JSON.stringify(msg.content);

      if (inLeadingSystem) {
        if (contentText && contentText.trim()) leadingSystemParts.push(contentText);
      } else if (contentText && contentText.trim()) {
        result.push({
          role: "user",
          content: `[System Note]\n${contentText}`,
        });
      }
    } else {
      if (inLeadingSystem) {
        inLeadingSystem = false;
        if (leadingSystemParts.length > 0) {
          result.push({
            role: "system",
            content: leadingSystemParts.join("\n\n"),
          });
        }
      }
      if (msg?.role === "assistant" && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        const patchedToolCalls = msg.tool_calls.map(tc => {
          if (!tc || typeof tc !== "object") return tc;
          const existingSig = tc?.extra_content?.google?.thought_signature;
          if (existingSig) return tc;
          const sig = getCachedThoughtSignature(tc.id) || "skip_thought_signature_validator";
          return {
            ...tc,
            extra_content: {
              ...(tc.extra_content && typeof tc.extra_content === "object" ? tc.extra_content : {}),
              google: {
                ...(tc.extra_content?.google && typeof tc.extra_content.google === "object" ? tc.extra_content.google : {}),
                thought_signature: sig,
              },
            },
          };
        });
        const nextAssistant = { ...msg, tool_calls: patchedToolCalls };
        if (nextAssistant.content === "" || (Array.isArray(nextAssistant.content) && nextAssistant.content.length === 0)) {
          nextAssistant.content = null;
        }
        const prevMsg = result[result.length - 1];
        if (prevMsg && prevMsg.role === "assistant") {
          if (!Array.isArray(prevMsg.tool_calls)) prevMsg.tool_calls = [];
          prevMsg.tool_calls.push(...patchedToolCalls);
          if (!prevMsg.content && nextAssistant.content) prevMsg.content = nextAssistant.content;
        } else {
          result.push(nextAssistant);
        }
      } else if (msg?.role === "assistant") {
        // Vertex AI Gemini rejects assistant messages that have neither text parts nor tool_calls.
        const isEmptyAssistant =
          msg.content == null ||
          (typeof msg.content === "string" && !msg.content.trim()) ||
          (Array.isArray(msg.content) && msg.content.every(p => !p || (p.type === "text" && (!p.text || !String(p.text).trim()))));
        if (!isEmptyAssistant) {
          result.push(msg);
        }
      } else if (msg?.role === "tool") {
        const toolContent =
          typeof msg.content === "string"
            ? (msg.content.trim() ? msg.content : "(empty)")
            : (msg.content == null ? "(empty)" : msg.content);
        result.push({ ...msg, content: toolContent });
      } else if (msg?.role === "user") {
        // OpenUI / Vertex AI checks `content.trim()` on every user message; empty or whitespace-only
        // placeholder user messages (common in SillyTavern presets) trigger HTTP 400 "User message cannot be empty".
        let userContent = msg.content;
        if (Array.isArray(userContent)) {
          userContent = userContent.filter(p => {
            if (!p) return false;
            if (typeof p === "string") return Boolean(p.trim());
            if (p.type === "text") return Boolean(p.text && String(p.text).trim());
            return true;
          });
          if (userContent.length > 0) {
            result.push({ ...msg, content: userContent });
          }
        } else if (typeof userContent === "string") {
          if (userContent.trim()) {
            result.push(msg);
          }
        } else if (userContent != null) {
          result.push(msg);
        }
      } else {
        result.push(msg);
      }
    }
  }

  if (inLeadingSystem && leadingSystemParts.length > 0) {
    result.push({
      role: "system",
      content: leadingSystemParts.join("\n\n"),
    });
  }

  // Ensure at least one non-system message exists so Gemini contents[] is never empty.
  if (!result.some(m => m.role !== "system")) {
    result.push({ role: "user", content: "." });
  }

  return result;
}

function normalizeGeminiToolSchemas(value) {
  if (Array.isArray(value)) return value.map(normalizeGeminiToolSchemas);
  if (!value || typeof value !== 'object') return value;
  const next = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === 'enum' && Array.isArray(child)) {
      // 过滤出基元类型，并强制一致
      const primitives = child.filter(x => x !== null && typeof x !== 'object');
      if (primitives.length === 0) {
        continue; // 抛弃空/非法 enum
      }
      const types = new Set(primitives.map(x => typeof x));
      if (types.size === 1) {
        // 类型一致，但如果同级 type 定义了且不匹配，统一转 string
        next[key] = primitives.map(normalizeGeminiToolSchemas);
      } else {
        // 混合类型，全部强转为 string，避免 Google 报错
        next[key] = primitives.map(x => String(x));
      }
      continue;
    }
    next[key] = normalizeGeminiToolSchemas(child);
  }
  // 如果当前对象有 enum 且全为 string，确保 type 如果存在也是 string 或包含 string
  if (Array.isArray(next.enum) && next.enum.every(x => typeof x === 'string')) {
    if (next.type && next.type !== 'string') {
      next.type = 'string';
    }
  }
  return next;
}
function answerMarkerHoldbackLength(text = '', marker = AUTO_TRUNCATE_MARKER) {
  const max = Math.min(marker.length - 1, text.length);
  for (let k = max; k > 0; k -= 1) {
    if (marker.startsWith(text.slice(text.length - k))) return k;
  }
  return 0;
}

// Wraps the client response. All proxy paths emit OpenAI-style SSE or JSON at
// this layer, so a single transform covers both openai and anthropic formats.
function createAnswerTruncatingResponse(res, marker = AUTO_TRUNCATE_MARKER, onTruncated = () => {}) {
  let mode = ''; // '' | 'sse' | 'buffer' | 'passthrough'
  let bufferedStatus = 200;
  let bufferedHeaders = {};
  let bufferedBody = '';
  let sseCarry = '';
  let holdback = '';
  let truncated = false;
  let chunkMeta = null;
  let abortUpstream = null;

  function buildChunk(delta, finishReason = null) {
    return {
      id: chunkMeta?.id || `chatcmpl-${newRequestId()}`,
      object: 'chat.completion.chunk',
      created: chunkMeta?.created || Math.floor(Date.now() / 1000),
      model: chunkMeta?.model || '',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    };
  }

  function emitContentChunk(content) {
    if (!content) return;
    res.write(`data: ${JSON.stringify(buildChunk({ content }))}\n\n`);
  }

  function flushHoldback() {
    if (!holdback) return;
    const pending = holdback;
    holdback = '';
    emitContentChunk(pending);
  }

  function finishTruncated() {
    truncated = true;
    onTruncated();
    holdback = '';
    res.write(`data: ${JSON.stringify(buildChunk({}, 'stop'))}\n\n`);
    res.write('data: [DONE]\n\n');
    if (!res.writableEnded) res.end();
    // 截断后立即断开上游连接，避免上游继续生成（及计费）被丢弃的内容
    if (abortUpstream) setImmediate(abortUpstream);
  }

  function handleSseLine(rawLine) {
    if (truncated) return;
    const trimmed = rawLine.trim();
    if (!trimmed.startsWith('data:')) {
      res.write(rawLine + '\n');
      return;
    }
    const payload = trimmed.slice(5).trim();
    if (payload === '[DONE]') {
      flushHoldback();
      res.write(rawLine + '\n');
      return;
    }
    let chunk;
    try {
      chunk = JSON.parse(payload);
    } catch {
      res.write(rawLine + '\n');
      return;
    }
    if (chunk?.id) {
      chunkMeta = {
        id: chunk.id,
        model: chunk.model || chunkMeta?.model || '',
        created: chunk.created || chunkMeta?.created,
      };
    }
    const choice = Array.isArray(chunk?.choices) ? chunk.choices[0] : null;
    const content = typeof choice?.delta?.content === 'string' ? choice.delta.content : '';
    if (!content) {
      if (choice?.finish_reason) flushHoldback();
      res.write(rawLine + '\n');
      return;
    }
    const combined = holdback + content;
    const markerIndex = combined.indexOf(marker);
    if (markerIndex >= 0) {
      holdback = '';
      emitContentChunk(combined.slice(0, markerIndex).replace(/\s+$/, ''));
      finishTruncated();
      return;
    }
    const hold = choice.finish_reason ? 0 : answerMarkerHoldbackLength(combined, marker);
    holdback = hold ? combined.slice(combined.length - hold) : '';
    choice.delta.content = combined.slice(0, combined.length - hold);
    res.write(`data: ${JSON.stringify(chunk)}\n`);
  }

  const wrapper = {
    headersSent: false,
    writableEnded: false,
    setUpstreamAbort(fn) {
      abortUpstream = typeof fn === 'function' ? fn : null;
    },
    get truncated() {
      return truncated;
    },
    writeHead(status, headers = {}) {
      wrapper.headersSent = true;
      if (mode) return wrapper;
      const contentType = String(headers?.['content-type'] || headers?.['Content-Type'] || '').toLowerCase();
      if (status >= 400) {
        mode = 'passthrough';
        res.writeHead(status, headers);
      } else if (contentType.includes('text/event-stream')) {
        mode = 'sse';
        res.writeHead(status, headers);
      } else {
        mode = 'buffer';
        bufferedStatus = status;
        bufferedHeaders = { ...headers };
      }
      return wrapper;
    },
    setHeader(name, value) {
      if (mode === 'buffer') bufferedHeaders[name] = value;
      else res.setHeader?.(name, value);
    },
    getHeader(name) {
      return res.getHeader?.(name);
    },
    write(chunk) {
      if (truncated || wrapper.writableEnded) return true;
      const str = typeof chunk === 'string' ? chunk : chunk.toString();
      if (mode === 'buffer') {
        bufferedBody += str;
        return true;
      }
      if (mode === 'sse') {
        sseCarry += str;
        const lines = sseCarry.split('\n');
        sseCarry = lines.pop() || '';
        for (const line of lines) {
          handleSseLine(line);
          if (truncated) break;
        }
        return true;
      }
      return res.write(chunk);
    },
    end(endData) {
      if (wrapper.writableEnded) return;
      if (endData) wrapper.write(endData);
      wrapper.writableEnded = true;
      if (truncated) return;
      if (mode === 'sse') {
        if (sseCarry) handleSseLine(sseCarry);
        if (!truncated) flushHoldback();
        if (!res.writableEnded) res.end();
        return;
      }
      if (mode === 'buffer') {
        let out = bufferedBody;
        try {
          const parsed = JSON.parse(bufferedBody);
          let changed = false;
          for (const choice of Array.isArray(parsed?.choices) ? parsed.choices : []) {
            const content = choice?.message?.content;
            if (typeof content !== 'string') continue;
            const markerIndex = content.indexOf(marker);
            if (markerIndex < 0) continue;
            choice.message.content = content.slice(0, markerIndex).replace(/\s+$/, '');
            changed = true;
          }
          if (changed) {
            truncated = true;
            onTruncated();
            out = JSON.stringify(parsed);
          }
        } catch { /* 非 JSON 响应原样透传 */ }
        const headers = { ...bufferedHeaders };
        for (const name of Object.keys(headers)) {
          const lower = name.toLowerCase();
          if (lower === 'content-length' || lower === 'transfer-encoding') delete headers[name];
        }
        headers['content-length'] = Buffer.byteLength(out);
        if (!res.headersSent) res.writeHead(bufferedStatus, headers);
        if (!res.writableEnded) res.end(out);
        return;
      }
      if (!res.writableEnded) res.end();
    },
  };
  return wrapper;
}

function cloneMessages(messages = []) {
  return JSON.parse(JSON.stringify(Array.isArray(messages) ? messages : []));
}

function rememberResponseState(responseId, messages = [], outputItems = []) {
  if (!responseId) return;
  const fullMessages = cloneMessages(messages);
  const toolCalls = [];
  let assistantText = '';
  for (const item of Array.isArray(outputItems) ? outputItems : []) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'function_call') {
      toolCalls.push({
        id: item.call_id || item.id || ('call_' + newRequestId()),
        type: 'function',
        function: {
          name: item.name || '',
          arguments: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments || {}),
        },
      });
    } else if (item.type === 'message' && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (part?.type === 'output_text' && part.text) assistantText += part.text;
      }
    }
  }
  if (toolCalls.length) {
    fullMessages.push({ role: 'assistant', content: null, tool_calls: toolCalls });
  } else if (assistantText) {
    fullMessages.push({ role: 'assistant', content: assistantText });
  }
  responseStateStore.set(responseId, { messages: fullMessages, createdAt: Date.now() });
  if (responseStateStore.size > RESPONSE_STATE_LIMIT) {
    const oldest = [...responseStateStore.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt)[0]?.[0];
    if (oldest) responseStateStore.delete(oldest);
  }
}

function hydrateResponsesMessages(data = {}, messages = []) {
  const previousId = data.previous_response_id;
  if (!previousId) return messages;
  const previous = responseStateStore.get(previousId);
  if (!previous) return messages;
  return [...cloneMessages(previous.messages), ...messages];
}

async function handleChatCompletions(req, res, body, requestId) {
  let data;
  try {
    data = JSON.parse(body);
  } catch (err) {
    writeGatewayLog('request_complete', {
      requestId,
      clientIp: getClientIp(req),
      statusCode: 400,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      errorMessage: err.message,
      body: truncateText(body),
    });
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Invalid JSON body', type: 'invalid_request' } }));
    return;
  }
  const logContext = buildLogContext(req, data);
  let modelName = data.model;
  const messageCount = Array.isArray(data.messages) ? data.messages.length : 0;
  const paramKeys = Object.keys(data).filter(k => !['model', 'messages', 'stream'].includes(k));
  writeGatewayLog('chat_request', {
    requestId,
    model: modelName || null,
    stream: Boolean(data.stream),
    messageCount,
    params: paramKeys,
    clientIp: logContext.clientIp,
    inputContent: logContext.inputContent,
    headers: sanitizeHeaders(req.headers),
  });

  if (!modelName) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'model is required', type: 'invalid_request' } }));
    writeGatewayLog('chat_rejected', {
      requestId,
      model: modelName || null,
      clientIp: logContext.clientIp,
      statusCode: 400,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      errorMessage: 'model is required',
      inputContent: logContext.inputContent,
    });
    return;
  }

  let routedId = modelName;
  let entry = modelMap.get(modelName);
  if (entry && !clientCanUseModel(req, modelName, entry.channelKey)) {
    entry = null;
  }
  if (!entry) {
    // Try partial match: any channel model that ends with the requested name
    const candidates = getAccessibleModelEntries(req).filter(([k]) => k.endsWith(modelName));
    if (candidates.length === 0) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Model not found: ${modelName}`, type: 'model_not_found' } }));
      logRequest(modelName, 'none', 0, false, requestLogOptions(logContext, requestId, 'model_not_found'));
      writeGatewayLog('request_complete', responseLogFields(logContext, {
        requestId,
        model: modelName,
        channel: 'none',
        statusCode: 404,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        errorMessage: `Model not found: ${modelName}`,
        availableModelCount: modelMap.size,
        accessibleModelCount: getAccessibleModelEntries(req).length,
      }));
      return;
    }
    // Use first match
    const [matched, info] = candidates[0];
    entry = info;
    routedId = matched;
    writeGatewayLog('model_partial_match', {
      requestId,
      requestedModel: modelName,
      matchedModel: matched,
      channelKey: entry.channelKey,
    });
  }

  const channel = config.channels[entry.channelKey];
  if (!clientCanUseChannel(req, entry.channelKey)) {
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `Model not found: ${modelName}`, type: 'model_not_found' } }));
    logRequest(modelName, 'none', 0, false, requestLogOptions(logContext, requestId, 'channel_not_allowed'));
    writeGatewayLog('request_complete', responseLogFields(logContext, {
      requestId,
      model: modelName,
      channel: 'none',
      statusCode: 404,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      errorMessage: 'channel_not_allowed',
      channelKey: entry.channelKey,
    }));
    return;
  }
  if (!channel) {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Channel not found', type: 'config_error' } }));
    logRequest(modelName, 'none', 0, false, 'channel_not_found');
    writeGatewayLog('request_complete', responseLogFields(logContext, {
      requestId,
      model: modelName,
      channel: 'none',
      statusCode: 500,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      errorMessage: 'Channel not found',
      channelKey: entry.channelKey,
    }));
    return;
  }

  const kind = capability(channel, routedId);
  if (kind !== 'chat') {
    const endpoint = kind === 'search' ? '/v1/search' : '/v1/images/generations';
    res.writeHead(400, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: { message: `Use ${endpoint} or /v1/mcp`, type: 'wrong_endpoint' } }));
  }
  const quota = consumeClientQuota(req, modelName);
  if (!quota.ok) {
    const statusCode = quota.statusCode || 429;
    res.writeHead(statusCode, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      error: {
        message: quota.message || 'Quota exceeded',
        type: statusCode === 401 ? 'auth_error' : 'quota_exceeded',
        quota_cost: quota.cost || getModelQuotaCost(modelName),
        quota_limit: quota.limit || 0,
        quota_used: quota.used || 0,
        quota_remaining: quota.remaining || 0,
      },
    }));
    logRequest(modelName, channel.name, 0, false, requestLogOptions(logContext, requestId, 'quota_exceeded'));
    writeGatewayLog('request_complete', responseLogFields(logContext, {
      requestId,
      model: modelName,
      channel: channel.name,
      channelKey: entry.channelKey,
      statusCode,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      errorMessage: quota.message || 'quota_exceeded',
      quotaCost: quota.cost || getModelQuotaCost(modelName),
      quotaLimit: quota.limit || 0,
      quotaUsed: quota.used || 0,
      quotaRemaining: quota.remaining || 0,
    }));
    return;
  }

  const upstreamModel = entry.upstreamModel;
  const realModel = stripModelPrefix(upstreamModel, entry.channelKey);
  const modelParams = getConfiguredModelParams(channel, modelName);
  // Channel-wide default: fills max_tokens only when the client sent no output limit of its own.
  const defaultMaxTokens = toPositiveInteger(channel.default_max_tokens);
  if (defaultMaxTokens && data.max_tokens == null && data.max_completion_tokens == null && modelParams.max_tokens == null) {
    modelParams.max_tokens = defaultMaxTokens;
  }
  const channelInput = channel.format === 'anthropic'
    ? { ...data, ...modelParams, model: realModel }
    : applyOpenAICompatiblePromptCache({ ...data, ...modelParams, model: realModel }, channel);
  const sanitized = sanitizePayloadForUpstream(channelInput, upstreamModel, entry.channelKey);
  data = sanitized.data;
  if (/gemini/i.test(upstreamModel)) {
    if (Array.isArray(data.messages)) {
      data = { ...data, messages: normalizeGeminiMessages(data.messages) };
    }
    if (Array.isArray(data.tools)) {
      data = { ...data, tools: normalizeGeminiToolSchemas(data.tools) };
    }
  }
  if (isForcedNonStreamModel(entry.channelKey, upstreamModel)) {
    data.stream = false;
  }
  if (entry.channelKey === 'tracerml') {
    const allowed = new Set(['model', 'messages', 'max_tokens', 'max_completion_tokens', 'stream', 'stream_options', 'response_format', 'n']);
    const filtered = {};
    for (const k of Object.keys(data)) {
      if (allowed.has(k)) filtered[k] = data[k];
    }
    if (filtered.n !== undefined && filtered.n !== 1) filtered.n = 1;
    if (Array.isArray(filtered.messages)) {
      filtered.messages = filtered.messages
        .map(m => {
          if (!m || typeof m !== 'object') return null;
          let text = '';
          if (typeof m.content === 'string') {
            text = m.content;
          } else if (Array.isArray(m.content)) {
            text = m.content
              .filter(p => p && (p.type === 'text' || typeof p.text === 'string'))
              .map(p => p.text || '')
              .join('\n');
          }
          if (!text || !text.trim()) return null;
          return { role: m.role, content: text };
        })
        .filter(Boolean);
    }
    data = filtered;
  }
  const autoTruncate = channel.auto_truncate === true;
  const autoTruncateMarker = String(channel.auto_truncate_marker || AUTO_TRUNCATE_MARKER);
  const autoTruncatePrompt = String(channel.auto_truncate_prompt || AUTO_TRUNCATE_PROMPT);
  if (autoTruncate && Array.isArray(data.messages)) {
    logContext.autoTruncateEnabled = true;
    logContext.autoTruncateMarker = autoTruncateMarker;
    data = { ...data, messages: injectAutoTruncatePrompt(data.messages, autoTruncatePrompt) };
    writeGatewayLog('auto_truncate_injected', {
      requestId,
      channelKey: entry.channelKey,
      channel: channel.name,
      messageCount: data.messages.length,
      marker: autoTruncateMarker,
    });
  }
  body = JSON.stringify(data);
  writeGatewayLog('model_routed', {
    requestId,
    requestedModel: modelName,
    upstreamModel,
    upstreamPayloadModel: realModel,
    channelKey: entry.channelKey,
    channel: channel.name,
    ...(quota.cost ? {
      quotaCost: quota.cost,
      quotaLimit: quota.limit || 0,
      quotaUsed: quota.used || 0,
      quotaRemaining: Number.isFinite(quota.remaining) ? quota.remaining : null,
    } : {}),
    finalParams: Object.keys(data).filter(k => !['model', 'messages', 'stream'].includes(k)),
    ...(Object.keys(modelParams).length ? { modelParams: Object.keys(modelParams) } : {}),
    ...(sanitized.removedParams.length ? { removedParams: sanitized.removedParams } : {}),
  });

  const clientRes = autoTruncate
    ? createAnswerTruncatingResponse(res, autoTruncateMarker, () => { logContext.autoTruncated = true; })
    : res;
  try {
    if (channel.format === 'anthropic') {
      await proxyAnthropicChatRequest(channel, req, clientRes, data, upstreamModel, modelName, requestId, logContext, entry.channelKey);
    } else {
      await proxyRequest(channel, req, clientRes, body, upstreamModel, requestId, logContext, entry.channelKey);
    }
  } catch (err) {
    console.error(`[${entry.channelKey}] proxy error:`, err.message);
    writeGatewayLog('request_complete', responseLogFields(logContext, {
      requestId,
      model: upstreamModel,
      channelKey: entry.channelKey,
      channel: channel.name,
      statusCode: 502,
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      errorMessage: err.message,
    }));
    if (!res.headersSent) {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: `Upstream error: ${err.message}`, type: 'proxy_error' } }));
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

async function handleModels(req, res, type = 'chat') {
  // Build model list from all channels
  const models = [];
  for (const [ckey, ch] of Object.entries(config.channels)) {
    for (const m of ch.models) {
      if (!clientCanUseModel(req, m, ckey) || capability(ch, m) !== type) continue;
      models.push({
        id: m,
        object: 'model',
        created: 0,
        owned_by: ch.name,
      });
    }
  }

  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ object: 'list', data: models }));
}

function getChannelKeyDashboard(channelKey, ch = {}) {
  const keys = getChannelKeys(ch);
  const disabledSet = new Set(Array.isArray(ch.disabled_keys) ? ch.disabled_keys : []);
  const forceEnabledSet = new Set(getForceEnabledChannelKeys(ch));
  const disabledMeta = ch.disabled_key_meta && typeof ch.disabled_key_meta === 'object'
    ? ch.disabled_key_meta
    : {};
  const rows = keys.map((key, index) => {
    const fingerprint = fingerprintKey(key, channelKey);
    const usage = stats.upstreamKeyUsage?.[fingerprint] || {};
    const meta = disabledMeta[key] || {};
    return {
      id: fingerprint,
      index,
      key,
      maskedKey: key.length <= 8 ? `${key.slice(0, 1)}***${key.slice(-1)}` : `${key.slice(0, 6)}…${key.slice(-4)}`,
      enabled: forceEnabledSet.has(key) || !disabledSet.has(key),
      forceEnabled: forceEnabledSet.has(key),
      disabledReason: meta.reason || '',
      disabledStatus: meta.status || null,
      disabledAt: meta.disabled_at || '',
      lastError: usage.lastError || meta.last_error || '',
      lastErrorAt: usage.lastErrorAt || meta.last_error_at || '',
      lastUsedAt: usage.lastUsedAt || null,
      lastStatus: usage.lastStatus || null,
      lastTestAt: usage.lastTestAt || null,
      lastTestStatus: usage.lastTestStatus || null,
      lastTestPassed: typeof usage.lastTestPassed === 'boolean' ? usage.lastTestPassed : null,
      totalRequests: Number(usage.totalRequests) || 0,
      totalErrors: Number(usage.totalErrors) || 0,
      totalInputTokens: Number(usage.totalInputTokens) || 0,
      totalOutputTokens: Number(usage.totalOutputTokens) || 0,
      proxyUrl: resolveKeyProxy(ch, fingerprint, key),
    };
  });
  return {
    channelKey,
    name: ch.name || channelKey,
    keys: rows,
    totals: rows.reduce((total, row) => ({
      total: total.total + 1,
      enabled: total.enabled + (row.enabled ? 1 : 0),
      disabled: total.disabled + (row.enabled ? 0 : 1),
      requests: total.requests + row.totalRequests,
      errors: total.errors + row.totalErrors,
      inputTokens: total.inputTokens + row.totalInputTokens,
      outputTokens: total.outputTokens + row.totalOutputTokens,
    }), { total: 0, enabled: 0, disabled: 0, requests: 0, errors: 0, inputTokens: 0, outputTokens: 0 }),
  };
}

function parseUpstreamTestPayload(text = '') {
  try {
    return JSON.parse(text);
  } catch {
    for (const line of String(text).split('\n')) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data: ')) continue;
      const payload = trimmed.slice(6);
      if (!payload || payload === '[DONE]') continue;
      try { return JSON.parse(payload); } catch { /* continue */ }
    }
  }
  return null;
}

async function testUpstreamChannelKey(channelKey, key, options = {}) {
  const ch = config.channels[channelKey];
  if (!ch) return { ok: false, pass: false, error: '渠道不存在', status: null };
  const trimmedKey = String(key || '').trim();
  if (!trimmedKey || !getChannelKeys(ch).includes(trimmedKey)) {
    return { ok: false, pass: false, error: 'Key 不存在', status: null };
  }
  const requestedModel = String(options.model || '').trim();
  const model = requestedModel || ch.models?.[0];
  if (!model) return { ok: false, pass: false, error: '渠道没有模型', status: null };
  if (!ch.models?.includes(model)) {
    return { ok: false, pass: false, error: '所选模型不属于当前渠道', status: null };
  }

  if (capability(ch, model) !== 'chat') {
    return { ok: false, pass: false, error: '工具模型不执行聊天测试，避免产生费用。请通过 /v1/mcp 调用。', status: null };
  }
  const realModel = stripModelPrefix(model, channelKey);
  const format = ch.format || '';
  const baseUrl = ch.base_url.replace(/\/+$/, '');
  let chatUrl;
  let headers;
  let requestBody;
  if (format === 'anthropic') {
    chatUrl = `${baseUrl}/messages`;
    headers = {
      'Content-Type': 'application/json',
      'x-api-key': trimmedKey,
      'anthropic-version': ch.anthropic_version || '2023-06-01',
    };
    requestBody = { model: realModel, max_tokens: 5, messages: [{ role: 'user', content: 'ping' }] };
  } else {
    chatUrl = `${baseUrl}${ch.endpoint_suffix || '/chat/completions'}`;
    headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${trimmedKey}` };
    requestBody = { model: realModel, messages: [{ role: 'user', content: 'ping' }], max_tokens: 5, stream: false };
  }

  try {
    const keyProxyUrl = resolveKeyProxy(ch, fingerprintKey(trimmedKey, channelKey), trimmedKey);
    const upstream = await requestViaProxy(chatUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
      timeoutMs: 1800000,
      proxyUrl: keyProxyUrl,
    });
    const text = await upstream.text();
    const data = parseUpstreamTestPayload(text);
    const errorMessage = data?.error?.message
      || (typeof data?.error === 'string' ? data.error : '')
      || data?.message
      || (upstream.ok ? '' : truncateText(text, 500))
      || (upstream.ok ? '' : `HTTP ${upstream.status}`);
    const pass = upstream.ok && !errorMessage;
    const verdict = pass
      ? { disable: false, retry: false, reason: '' }
      : classifyUpstreamKeyFailure(upstream.status, errorMessage);
    let autoDisabled = false;
    let reenabled = false;
    if (!pass && verdict.disable && options.autoDisable !== false) {
      autoDisabled = disableUpstreamChannelKey(channelKey, trimmedKey, {
        status: upstream.status,
        reason: verdict.reason,
        error: errorMessage,
      });
    } else if (pass && options.reenable === true && isKeyDisabled(ch, trimmedKey)) {
      reenabled = enableUpstreamChannelKey(channelKey, trimmedKey);
    }
    const reply = data?.choices?.[0]?.message?.content
      || data?.content?.[0]?.text
      || data?.output_text
      || (pass ? '(ok)' : '');
    recordUpstreamKeyTest(fingerprintKey(trimmedKey, channelKey), {
      success: pass,
      statusCode: upstream.status,
      error: errorMessage || verdict.reason,
    });
    return {
      ok: true,
      pass,
      status: upstream.status,
      id: fingerprintKey(trimmedKey, channelKey),
      key: trimmedKey,
      model,
      reply: truncateText(reply, 200),
      error: pass ? '' : (errorMessage || verdict.reason || `HTTP ${upstream.status}`),
      reason: pass ? '' : (verdict.reason || `http_${upstream.status}`),
      excerpt: truncateText(text, 300),
      autoDisabled,
      reenabled,
    };
  } catch (err) {
    recordUpstreamKeyTest(fingerprintKey(trimmedKey, channelKey), {
      success: false,
      statusCode: null,
      error: `network:${err.message}`,
    });
    return {
      ok: true,
      pass: false,
      status: null,
      id: fingerprintKey(trimmedKey, channelKey),
      key: trimmedKey,
      model,
      error: `network:${err.message}`,
      reason: `network:${err.message}`,
      autoDisabled: false,
      reenabled: false,
    };
  }
}

async function handleConfigAPI(req, res, url, body) {
  if (url === '/api/search/test' && req.method === 'POST') {
    res.removeHeader('Access-Control-Allow-Origin');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    if (!detectorSameOrigin(req)) {
      res.writeHead(403);
      res.end(JSON.stringify({ ok: false, error: '仅允许管理页面发起测试' }));
      return true;
    }
    const d = JSON.parse(body);
    try {
      const key = String(d.key || '').trim();
      const ch = { format: d.format, base_url: d.base_url, search_protocol: d.search_protocol };
      const original = config.channels[d.channelKey];
      const fingerprint = fingerprintKey(key, d.channelKey || '');
      if (original && getActiveChannelKeys(original).includes(key) && original.base_url === ch.base_url) {
        ch.proxy_url = resolveKeyProxy(original, fingerprint, key);
      }
      const query = String(d.query || '').trim();
      if (!query || query.length > 500) throw Object.assign(new Error('测试关键词长度应为 1–500'), {status:400});
      const results = await searchUpstream(ch, { key, fingerprint }, query, 3);
      res.end(JSON.stringify({ ok: true, results }));
    } catch (err) {
      res.end(JSON.stringify({ ok: false, error: err.status ? err.message : '上游连接失败或响应不是 JSON，请检查地址与协议' }));
    }
    return true;
  }
  if (url === '/api/config' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const savedButtons = Array.isArray(config.website_buttons) ? config.website_buttons : [];
    const channelWebsiteButtons = Object.entries(config.channels || {})
      .filter(([, ch]) => ch?.website)
      .map(([key, ch]) => ({ key: `channel:${key}`, name: ch.name || key, url: ch.website, source: 'channel' }));
    const websiteButtons = savedButtons.length ? savedButtons : channelWebsiteButtons;
    res.end(JSON.stringify({
      port: config.port,
      admin_key: config.api_key,
      search_presets: searchPresets,
      channels: config.channels,
      website_buttons: websiteButtons,
      api_keys: getClientKeyDashboardEntries(),
    }));
    return true;
  }

  if (url.startsWith('/api/config/channel-keys?') && req.method === 'GET') {
    const parsed = new URL(url, 'http://localhost');
    const channelKey = String(parsed.searchParams.get('channelKey') || '');
    const ch = config.channels[channelKey];
    if (!ch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, ...getChannelKeyDashboard(channelKey, ch) }));
    return true;
  }

  if (url.startsWith('/api/config/channel-keys/export?') && req.method === 'GET') {
    const parsed = new URL(url, 'http://localhost');
    const channelKey = String(parsed.searchParams.get('channelKey') || '');
    const only = String(parsed.searchParams.get('only') || 'all');
    const ch = config.channels[channelKey];
    if (!ch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    const disabled = new Set(ch.disabled_keys || []);
    let keys = getChannelKeys(ch);
    if (only === 'enabled') keys = keys.filter(key => !disabled.has(key));
    if (only === 'disabled') keys = keys.filter(key => disabled.has(key));
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${channelKey}-keys-${only}-${stamp}.txt"`,
    });
    res.end(keys.join('\n') + (keys.length ? '\n' : ''));
    return true;
  }

  if (url === '/api/config/export' && req.method === 'GET') {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="api-gateway-backup-${stamp}.json"`,
    });
    // v2 备份：config 覆盖渠道/Key/调用 Key/网站按钮等全部可变配置，stats 覆盖用量统计。
    res.end(JSON.stringify({
      backup_version: 2,
      exported_at: new Date().toISOString(),
      config,
      stats,
    }, null, 2));
    return true;
  }

  if (url === '/api/config/api-key' && req.method === 'POST') {
    const d = JSON.parse(body);
    const nextKey = String(d.api_key || '').trim();
    if (nextKey.length < 4) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '管理 Key 至少 4 位' }));
      return true;
    }
    config.api_key = nextKey;
    saveConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (url === '/api/config/website-buttons/save' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const rawButtons = Array.isArray(d.website_buttons) ? d.website_buttons : [];
    const seen = new Set();
    const buttons = [];
    for (const item of rawButtons) {
      const name = String(item?.name || '').trim().slice(0, 80);
      const rawUrl = String(item?.url || '').trim();
      if (!name || !rawUrl) continue;
      let normalizedUrl = rawUrl;
      if (!/^https?:\/\//i.test(normalizedUrl)) normalizedUrl = `https://${normalizedUrl}`;
      try {
        const parsed = new URL(normalizedUrl);
        if (!['http:', 'https:'].includes(parsed.protocol)) continue;
        normalizedUrl = parsed.toString();
      } catch {
        continue;
      }
      const dedupeKey = `${name}
${normalizedUrl}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      buttons.push({ name, url: normalizedUrl });
    }
    config.website_buttons = buttons;
    saveConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, website_buttons: buttons }));
    return true;
  }

  if (url === '/api/config/client-keys/generate' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const count = Math.min(Math.max(parseInt(d.count || '1', 10) || 1, 1), 100);
    const prefix = String(d.prefix || 'key').trim().replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'key';
    const allowedChannels = normalizeStringArray(d.allowed_channels);
    const allowedModels = normalizeStringArray(d.allowed_models);
    const quotaLimit = Math.max(0, Math.floor(Number(d.quota_limit) || 0));
    const expiresAt = normalizeExpiresAt(d.expires_at);
    const existingEntries = getClientKeyEntries();
    const existing = new Set(existingEntries.map(entry => entry.key));
    const created = [];
    while (created.length < count) {
      const key = `${prefix}-${crypto.randomBytes(18).toString('base64url')}`;
      if (!existing.has(key)) {
        existing.add(key);
        created.push({
          key,
          name: count === 1 ? prefix : `${prefix}-${created.length + 1}`,
          allowed_channels: allowedChannels,
          allowed_models: allowedModels,
          quota_limit: quotaLimit,
          quota_used: 0,
          expires_at: expiresAt,
          enabled: true,
        });
      }
    }
    saveClientKeyEntries([...existingEntries, ...created]);
    saveConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      keys: created.map(entry => entry.key),
      api_keys: getClientKeyDashboardEntries(),
    }));
    return true;
  }

  if (url === '/api/config/client-keys/save' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const key = String(d.key || '').trim();
    if (!key) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '调用 Key 不能为空' }));
      return true;
    }
    if (key === config.api_key) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '调用 Key 不能和管理 Key 相同' }));
      return true;
    }
    const entries = getClientKeyEntries();
    const index = entries.findIndex(entry => entry.key === key);
    const nextEntry = {
      key,
      name: String(d.name || '').trim(),
      // Unknown names are kept on purpose: filtering them out could empty the
      // list, and an empty list means "no restriction".
      allowed_channels: normalizeStringArray(d.allowed_channels),
      allowed_models: normalizeStringArray(d.allowed_models),
      quota_limit: Math.max(0, Math.floor(Number(d.quota_limit) || 0)),
      quota_used: Math.max(0, Math.floor(Number(d.quota_used) || 0)),
      expires_at: normalizeExpiresAt(d.expires_at),
      enabled: d.enabled !== false,
    };
    if (index >= 0) entries[index] = nextEntry;
    else entries.push(nextEntry);
    saveClientKeyEntries(entries);
    saveConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, api_keys: getClientKeyDashboardEntries() }));
    return true;
  }

  if (url === '/api/config/client-keys/delete' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const key = String(d.key || '').trim();
    const entries = getClientKeyEntries();
    if (!key || !entries.some(entry => entry.key === key)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '调用 Key 不存在' }));
      return true;
    }
    saveClientKeyEntries(entries.filter(entry => entry.key !== key));
    saveConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, api_keys: getClientKeyDashboardEntries() }));
    return true;
  }

  if (url === '/api/config/import' && req.method === 'POST') {
    try {
      const parsed = JSON.parse(body);
      const imported = normalizeImportedConfig(parsed);
      // v2 备份携带 stats（用量统计）；v1 旧备份没有该字段，跳过即可。
      const importedStats = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        && parsed.stats && typeof parsed.stats === 'object' && !Array.isArray(parsed.stats)
        ? parsed.stats
        : null;
      for (const key of Object.keys(config)) {
        delete config[key];
      }
      Object.assign(config, imported);
      saveConfig();
      rebuildModelMap();
      if (importedStats) {
        resetStats();
        Object.assign(stats, importedStats);
        stats.totalRequests = Number(stats.totalRequests) || 0;
        if (!Array.isArray(stats.recentLogs)) stats.recentLogs = [];
        for (const field of ['modelUsage', 'channelUsage', 'ipUsage', 'dailyStats', 'hourlyStats', 'upstreamKeyUsage', 'clientKeyUsage']) {
          if (!stats[field] || typeof stats[field] !== 'object' || Array.isArray(stats[field])) stats[field] = {};
        }
        saveStats();
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: true,
        channels: Object.keys(config.channels || {}).length,
        models: [...modelMap.keys()].length,
        statsRestored: Boolean(importedStats),
      }));
      return true;
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message || '导入失败' }));
      return true;
    }
  }

  if (url.startsWith('/api/logs') && req.method === 'GET') {
    const parsed = new URL(url, 'http://localhost');
    const rawLimit = parsed.searchParams.get('limit') || '100';
    const parsedLimit = parseInt(rawLimit, 10);
    const limit = rawLimit === 'all' || parsedLimit === 0
      ? 0
      : Math.max(Number.isFinite(parsedLimit) ? parsedLimit : 100, 1);
    const page = Math.max(parseInt(parsed.searchParams.get('page') || '1', 10) || 1, 1);
    const pageSizeValue = parseInt(parsed.searchParams.get('pageSize') || String(limit || 100), 10);
    const pageSize = Math.max(Number.isFinite(pageSizeValue) ? pageSizeValue : 100, 1);
    const event = parsed.searchParams.get('event') || '';
    const search = parsed.searchParams.get('search') || '';
    const ip = parsed.searchParams.get('ip') || '';
    const result = readVisibleGatewayLogs({
      limit: rawLimit === 'all' ? pageSize : Math.min(limit || pageSize, pageSize),
      offset: (page - 1) * pageSize,
      event,
      search,
      ip,
      returnMeta: true,
    });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      file: currentLogFile(),
      logs: result.logs,
      total: result.total,
      events: result.events,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(result.total / pageSize)),
    }));
    return true;
  }

  if (url === '/api/logs/clear' && req.method === 'POST') {
    try {
      clearCurrentGatewayLog();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, file: currentLogFile() }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err.message || '清空日志失败' }));
    }
    return true;
  }

  if (url === '/api/stats' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(stats));
    return true;
  }

  if (url === '/api/stats/reset' && req.method === 'POST') {
    resetStats();
    saveStats();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (url === '/api/config/save' && req.method === 'POST') {
    const d = JSON.parse(body);
    const {
      channelKey,
      name,
      base_url,
      key,
      keys,
      models,
      format,
      anthropic_version,
      prompt_cache_enabled,
      prompt_cache_ttl,
      anthropic_thinking_type,
      anthropic_thinking_budget_tokens,
      anthropic_output_effort,
      anthropic_thinking_display,
      model_prefix,
      website,
      auto_truncate,
      auto_truncate_marker,
      auto_truncate_prompt,
      key_strategy,
      endpoint_suffix,
      enabled,
      isNew,
      previousChannelKey,
    } = d;

    if (!channelKey) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'channelKey required' }));
      return true;
    }

    if (isNew && config.channels[channelKey]) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道 key 已存在' }));
      return true;
    }

    const oldChannelKey = !isNew && previousChannelKey ? String(previousChannelKey) : channelKey;
    const isRename = !isNew && oldChannelKey !== channelKey;

    if (!isNew && oldChannelKey && !config.channels[oldChannelKey]) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '原渠道不存在' }));
      return true;
    }

    if (isRename && config.channels[channelKey]) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '新前缀已存在' }));
      return true;
    }

    const existingChannel = config.channels[oldChannelKey] || config.channels[channelKey] || {};
    // Sending neither `key` nor `keys` leaves the channel's key list untouched.
    const clearSearchKeys = isSearch({format: format || existingChannel.format}) && Array.isArray(keys) && keys.length === 0 && key === '';
    const configuredKeys = normalizeKeyList([
      key || (clearSearchKeys ? '' : existingChannel.key) || '',
      ...(Array.isArray(keys) ? keys : (key ? [] : getChannelKeys(existingChannel))),
    ]);
    const targetFormat = format || existingChannel.format;
    let searchProtocol;
    if (isSearch({format: targetFormat}) || String(targetFormat || '').startsWith('search-')) {
      const draft = { format: targetFormat, base_url: base_url || existingChannel.base_url,
        search_protocol: d.search_protocol ?? (targetFormat === existingChannel.format ? existingChannel.search_protocol : undefined) };
      try {
        searchProtocol = searchConfig(draft);
        if (!configuredKeys.length && !acceptsNoKey(draft)) throw new Error('请填写上游 Key');
        if (existingChannel.base_url && (new URL(existingChannel.base_url).origin !== new URL(draft.base_url).origin || existingChannel.format !== targetFormat)
            && configuredKeys.some(k => getChannelKeys(existingChannel).includes(k))) throw new Error('切换地址或服务商时请更换上游 Key');
      } catch (error) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: error.message }));
        return true;
      }
    }
    config.channels[channelKey] = normalizeChannelForSave({
      ...(searchProtocol ? {search_protocol: searchProtocol} : {}),
      name: name || existingChannel.name || channelKey,
      base_url: base_url || existingChannel.base_url || '',
      key: configuredKeys[0] || '',
      keys: configuredKeys,
      disabled_keys: existingChannel.disabled_keys,
      disabled_key_meta: existingChannel.disabled_key_meta,
      force_enabled_keys: existingChannel.force_enabled_keys,
      ...(format || existingChannel.format ? { format: format || existingChannel.format } : {}),
      ...(anthropic_version || existingChannel.anthropic_version ? { anthropic_version: anthropic_version || existingChannel.anthropic_version } : {}),
      ...(prompt_cache_enabled ? { prompt_cache_enabled: true, prompt_cache_ttl } : {}),
      ...(anthropic_thinking_type && anthropic_thinking_type !== 'off' ? { anthropic_thinking_type } : {}),
      ...(anthropic_thinking_type === 'enabled' ? { anthropic_thinking_budget_tokens: toPositiveInteger(anthropic_thinking_budget_tokens, 32000) } : {}),
      ...(anthropic_thinking_type === 'adaptive' && anthropic_output_effort ? { anthropic_output_effort } : {}),
      ...(anthropic_thinking_type === 'adaptive' && anthropic_thinking_display ? { anthropic_thinking_display } : {}),
      ...(Object.prototype.hasOwnProperty.call(d, 'model_prefix') ? { model_prefix } : {}),
      ...(Object.prototype.hasOwnProperty.call(d, 'website') ? { website } : (existingChannel.website ? { website: existingChannel.website } : {})),
      ...(Object.prototype.hasOwnProperty.call(d, 'auto_truncate')
        ? (auto_truncate === true || auto_truncate === 'true' ? { auto_truncate: true } : {})
        : (existingChannel.auto_truncate ? { auto_truncate: true } : {})),
      ...(Object.prototype.hasOwnProperty.call(d, 'auto_truncate_marker')
        ? { auto_truncate_marker: String(auto_truncate_marker || '').trim() }
        : (existingChannel.auto_truncate_marker ? { auto_truncate_marker: existingChannel.auto_truncate_marker } : {})),
      ...(Object.prototype.hasOwnProperty.call(d, 'auto_truncate_prompt')
        ? { auto_truncate_prompt: String(auto_truncate_prompt || '') }
        : (existingChannel.auto_truncate_prompt ? { auto_truncate_prompt: existingChannel.auto_truncate_prompt } : {})),
      ...(Object.prototype.hasOwnProperty.call(d, 'key_strategy')
        ? (key_strategy === 'sticky' ? { key_strategy: 'sticky' } : {})
        : (existingChannel.key_strategy === 'sticky' ? { key_strategy: 'sticky' } : {})),
      ...(Object.prototype.hasOwnProperty.call(d, 'endpoint_suffix')
        ? { endpoint_suffix }
        : (existingChannel.endpoint_suffix ? { endpoint_suffix: existingChannel.endpoint_suffix } : {})),
      ...(existingChannel.model_params && typeof existingChannel.model_params === 'object'
        ? { model_params: existingChannel.model_params }
        : {}),
      ...(existingChannel.model_overrides && typeof existingChannel.model_overrides === 'object'
        ? { model_overrides: existingChannel.model_overrides }
        : {}),
      ...(toPositiveInteger(existingChannel.default_max_tokens)
        ? { default_max_tokens: toPositiveInteger(existingChannel.default_max_tokens) }
        : {}),
      // Preserve server-managed family routing when editing a channel in UI.
      ...(existingChannel.claude_provider ? { claude_provider: existingChannel.claude_provider } : {}),
      ...(existingChannel.key_proxies && typeof existingChannel.key_proxies === 'object' && !Array.isArray(existingChannel.key_proxies)
        ? { key_proxies: existingChannel.key_proxies } : {}),
      ...(existingChannel.proxy_url ? { proxy_url: existingChannel.proxy_url } : {}),
      enabled: enabled !== false,
      models: format?.startsWith('search-') && !models?.length ? [`[${channelKey}]web`] : models || [],
    });

    if (isRename) {
      delete config.channels[oldChannelKey];
      channelKeyCursors.delete(oldChannelKey);
      saveClientKeyEntries(getClientKeyEntries().map(entry => ({
        ...entry,
        allowed_channels: normalizeStringArray(entry.allowed_channels.map(key => key === oldChannelKey ? channelKey : key)),
      })));
    }

    rebuildModelMap();
    saveConfig();
    console.log(`[config] saved channel: ${channelKey}`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (url === '/api/config/delete' && req.method === 'POST') {
    const d = JSON.parse(body);
    const { channelKey } = d;
    if (!channelKey || !config.channels[channelKey]) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    delete config.channels[channelKey];
    rebuildModelMap();
    saveConfig();
    console.log(`[config] deleted channel: ${channelKey}`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (url === '/api/config/channel-enabled' && req.method === 'POST') {
    const d = JSON.parse(body);
    const { channelKey, enabled } = d;
    if (!channelKey || !config.channels[channelKey]) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    config.channels[channelKey] = normalizeChannelForSave({
      ...config.channels[channelKey],
      enabled: enabled !== false,
    });
    if (enabled === false) channelKeyCursors.delete(channelKey);
    rebuildModelMap();
    saveConfig();
    console.log(`[config] ${enabled === false ? 'disabled' : 'enabled'} channel: ${channelKey}`);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (url === '/api/config/add-model' && req.method === 'POST') {
    const d = JSON.parse(body);
    const { channelKey, model } = d;
    if (!channelKey || !config.channels[channelKey]) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    if (!config.channels[channelKey].models.includes(model)) {
      config.channels[channelKey].models.push(model);
      rebuildModelMap();
      saveConfig();
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (url === '/api/config/remove-model' && req.method === 'POST') {
    const d = JSON.parse(body);
    const { channelKey, model } = d;
    if (!channelKey || !config.channels[channelKey]) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    config.channels[channelKey].models = config.channels[channelKey].models.filter(m => m !== model);
    rebuildModelMap();
    saveConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (url === '/api/probe-models' && req.method === 'POST') {
    try {
      const d = JSON.parse(body);
      const { base_url, key } = d;
      if (!base_url || !key) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: '缺少 base_url 或 key' }));
        return true;
      }
      const rootUrl = base_url.replace(/\/+$/, '');
      const modelsUrl = rootUrl + '/models';
      const upstream = await fetch(modelsUrl, {
        headers: { 'Authorization': `Bearer ${key}`, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(10000),
      });
      const text = await upstream.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(`上游返回非 JSON (${upstream.status})，URL: /models`);
      }
      if (!upstream.ok) {
        throw new Error(json?.error?.message || json?.message || `上游 HTTP ${upstream.status}`);
      }
      const modelEntries = Array.isArray(json.data) ? json.data : Array.isArray(json.models) ? json.models : [];
      const models = [...new Set(modelEntries
        .filter(m => typeof m !== 'object' || (m?.is_deprecated !== true && m?.capabilities?.operation !== 'embedding'))
        .map(m => typeof m === 'string' ? m : m?.id || m?.model_tag)
        .filter(Boolean))];
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, models }));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    }
    return true;
  }

  if (url === '/api/test-channel' && req.method === 'POST') {
    try {
      const d = JSON.parse(body);
      const { channelKey } = d;
      const ch = config.channels[channelKey];
      if (!ch) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
        return true;
      }
      if (!isChannelEnabled(ch)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: '渠道已禁用' }));
        return true;
      }
      const model = d.model || ch.models[0];
      if (!model) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: '渠道没有模型' }));
        return true;
      }
      const activeKeys = getActiveChannelKeys(ch);
      if (!activeKeys.length) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: '渠道没有可用 Key，请先恢复或导入 Key' }));
        return true;
      }
      const result = await testUpstreamChannelKey(channelKey, activeKeys[0], { model, autoDisable: true });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        ok: result.pass === true,
        model: result.model || model,
        reply: result.reply || '',
        error: result.pass ? '' : (result.error || result.reason || '测试失败'),
        status: result.status,
        autoDisabled: result.autoDisabled === true,
      }));
    } catch (e) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: e.message }));
    }
    return true;
  }

  // ==================== Channel Key 管理 ====================

  if (url === '/api/config/channel-keys/test' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const result = await testUpstreamChannelKey(d.channelKey, d.key, {
      model: d.model,
      reenable: d.reenable === true,
      autoDisable: d.autoDisable !== false,
    });
    res.writeHead(result.ok === false ? 400 : 200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(result));
    return true;
  }

  if (url === '/api/config/channel-keys/batch-test' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const channelKey = String(d.channelKey || '');
    const ch = config.channels[channelKey];
    if (!ch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    const allKeys = getChannelKeys(ch);
    const model = String(d.model || '').trim();
    if (!model || !ch.models?.includes(model)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: model ? '所选模型不属于当前渠道' : '请选择测试模型' }));
      return true;
    }
    const requestedKeys = normalizeKeyList(Array.isArray(d.keys) ? d.keys : []);
    const targets = (requestedKeys.length ? requestedKeys : allKeys)
      .filter(key => allKeys.includes(key));
    const concurrency = Math.min(Math.max(parseInt(d.concurrency || '5', 10) || 5, 1), 20);
    const results = new Array(targets.length);
    let cursor = 0;
    async function worker() {
      while (cursor < targets.length) {
        const index = cursor++;
        results[index] = await testUpstreamChannelKey(channelKey, targets[index], {
          model,
          reenable: d.reenable === true,
          autoDisable: d.autoDisable !== false,
        });
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, targets.length || 1) }, () => worker()));
    const passed = results.filter(result => result.pass).length;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      model,
      results,
      summary: { total: results.length, pass: passed, fail: results.length - passed },
    }));
    return true;
  }

  if (url === '/api/config/channel-keys/force-enable' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const channelKey = String(d.channelKey || '');
    const ch = config.channels[channelKey];
    if (!ch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    const allKeys = getChannelKeys(ch);
    const targetKeys = d.all === true
      ? allKeys
      : normalizeKeyList(Array.isArray(d.keys) ? d.keys : [d.key]).filter(key => allKeys.includes(key));
    if (!targetKeys.length) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '请选择至少一个 Key' }));
      return true;
    }
    const enabled = d.enabled !== false;
    const forceSet = new Set(getForceEnabledChannelKeys(ch));
    for (const key of targetKeys) enabled ? forceSet.add(key) : forceSet.delete(key);
    const disabledKeys = enabled ? (ch.disabled_keys || []).filter(key => !forceSet.has(key)) : (ch.disabled_keys || []);
    config.channels[channelKey] = normalizeChannelForSave({
      ...ch,
      force_enabled_keys: [...forceSet],
      disabled_keys: disabledKeys,
    });
    channelKeyCursors.delete(channelKey);
    saveConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, updated: targetKeys.length, enabled }));
    return true;
  }

  if (url === '/api/config/channel-keys/disable' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const { channelKey, key } = d;
    const ch = config.channels[channelKey];
    if (!ch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    const trimmedKey = String(key || '').trim();
    if (!trimmedKey || !getChannelKeys(ch).includes(trimmedKey)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Key 不存在' }));
      return true;
    }
    disableUpstreamChannelKey(channelKey, trimmedKey, { reason: 'manual' });
    rebuildModelMap();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (url === '/api/config/channel-keys/enable' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const { channelKey, key } = d;
    const ch = config.channels[channelKey];
    if (!ch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    const trimmedKey = String(key || '').trim();
    if (!trimmedKey || !getChannelKeys(ch).includes(trimmedKey)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Key 不存在' }));
      return true;
    }
    enableUpstreamChannelKey(channelKey, trimmedKey);
    rebuildModelMap();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (url === '/api/config/channel-keys/enable-all' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const channelKey = String(d.channelKey || '');
    const ch = config.channels[channelKey];
    if (!ch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    let enabled = 0;
    for (const key of [...(ch.disabled_keys || [])]) {
      if (enableUpstreamChannelKey(channelKey, key)) enabled++;
    }
    rebuildModelMap();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, enabled }));
    return true;
  }

  if (url === '/api/config/channel-keys/edit' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const channelKey = String(d.channelKey || '');
    const oldKey = String(d.key || '').trim();
    const newKey = String(d.newKey || '').trim();
    const ch = config.channels[channelKey];
    if (!ch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    const allKeys = getChannelKeys(ch);
    const index = allKeys.indexOf(oldKey);
    if (index < 0) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Key 不存在' }));
      return true;
    }
    if (!newKey) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '新 Key 不能为空' }));
      return true;
    }
    if (allKeys.some((key, keyIndex) => key === newKey && keyIndex !== index)) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '新 Key 已存在' }));
      return true;
    }
    const nextKeys = [...allKeys];
    nextKeys[index] = newKey;
    const wasDisabled = isKeyDisabled(ch, oldKey);
    const wasForceEnabled = getForceEnabledChannelKeys(ch).includes(oldKey);
    const disabledKeys = (ch.disabled_keys || []).filter(key => key !== oldKey);
    if (wasDisabled) disabledKeys.push(newKey);
    const disabledMeta = { ...(ch.disabled_key_meta || {}) };
    if (disabledMeta[oldKey]) {
      disabledMeta[newKey] = disabledMeta[oldKey];
      delete disabledMeta[oldKey];
    }
    const oldFp = fingerprintKey(oldKey, channelKey);
    const newFp = fingerprintKey(newKey, channelKey);
    let keyProxies = ch.key_proxies && typeof ch.key_proxies === 'object' && !Array.isArray(ch.key_proxies) ? { ...ch.key_proxies } : null;
    if (keyProxies && oldFp !== newFp && Object.prototype.hasOwnProperty.call(keyProxies, oldFp)) {
      keyProxies[newFp] = keyProxies[oldFp];
      delete keyProxies[oldFp];
    }
    config.channels[channelKey] = normalizeChannelForSave({
      ...ch,
      key: nextKeys[0],
      keys: nextKeys,
      disabled_keys: disabledKeys,
      disabled_key_meta: disabledMeta,
      force_enabled_keys: getForceEnabledChannelKeys(ch).filter(key => key !== oldKey).concat(wasForceEnabled ? [newKey] : []),
      ...(keyProxies ? { key_proxies: keyProxies } : {}),
    });
    channelKeyCursors.delete(channelKey);
    saveConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, id: fingerprintKey(newKey, channelKey) }));
    return true;
  }

  if (url === '/api/config/channel-keys/delete-batch' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const channelKey = String(d.channelKey || '');
    const ch = config.channels[channelKey];
    if (!ch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    const allKeys = getChannelKeys(ch);
    const deleteSet = new Set(normalizeKeyList(Array.isArray(d.keys) ? d.keys : []));
    const remainingKeys = allKeys.filter(key => !deleteSet.has(key));
    const deleted = allKeys.length - remainingKeys.length;
    if (!deleted) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, deleted: 0, total: allKeys.length }));
      return true;
    }
    if (!remainingKeys.length) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '至少保留一个 Key' }));
      return true;
    }
    let keyProxies = ch.key_proxies && typeof ch.key_proxies === 'object' && !Array.isArray(ch.key_proxies) ? { ...ch.key_proxies } : null;
    if (keyProxies) {
      const remainingFps = new Set(remainingKeys.map(key => fingerprintKey(key, channelKey)));
      keyProxies = Object.fromEntries(Object.entries(keyProxies).filter(([fp]) => remainingFps.has(fp)));
    }
    config.channels[channelKey] = normalizeChannelForSave({ ...ch, key: remainingKeys[0], keys: remainingKeys, force_enabled_keys: getForceEnabledChannelKeys(ch).filter(key => remainingKeys.includes(key)), ...(keyProxies ? { key_proxies: keyProxies } : {}) });
    channelKeyCursors.delete(channelKey);
    saveConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, deleted, total: remainingKeys.length }));
    return true;
  }

  if (url === '/api/config/channel-keys/delete-disabled' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const channelKey = String(d.channelKey || '');
    const ch = config.channels[channelKey];
    if (!ch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    const allKeys = getChannelKeys(ch);
    const disabledSet = new Set(ch.disabled_keys || []);
    const remainingKeys = allKeys.filter(key => !disabledSet.has(key));
    if (!remainingKeys.length && allKeys.length) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '不能删除全部 Key，请先恢复至少一个' }));
      return true;
    }
    config.channels[channelKey] = normalizeChannelForSave({ ...ch, key: remainingKeys[0] || '', keys: remainingKeys, force_enabled_keys: getForceEnabledChannelKeys(ch).filter(key => remainingKeys.includes(key)) });
    channelKeyCursors.delete(channelKey);
    saveConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, deleted: allKeys.length - remainingKeys.length, total: remainingKeys.length }));
    return true;
  }

  if (url === '/api/config/channel-keys/delete' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const { channelKey, key } = d;
    const ch = config.channels[channelKey];
    if (!ch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    const trimmedKey = String(key || '').trim();
    const allKeys = getChannelKeys(ch);
    if (!allKeys.includes(trimmedKey)) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Key 不存在' }));
      return true;
    }
    if (allKeys.length <= 1) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '至少保留一个 Key' }));
      return true;
    }
    const remainingKeys = allKeys.filter(k => k !== trimmedKey);
    config.channels[channelKey] = normalizeChannelForSave({
      ...ch,
      key: remainingKeys[0],
      keys: remainingKeys,
      force_enabled_keys: getForceEnabledChannelKeys(ch).filter(key => remainingKeys.includes(key)),
    });
    rebuildModelMap();
    saveConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return true;
  }

  if (url === '/api/config/channel-keys/import' && req.method === 'POST') {
    const d = JSON.parse(body || '{}');
    const { channelKey, keys: keysText } = d;
    const ch = config.channels[channelKey];
    if (!ch) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '渠道不存在' }));
      return true;
    }
    const existingKeys = getChannelKeys(ch);
    const newKeys = normalizeKeyList([
      ...existingKeys,
      ...String(keysText || '').split(/[\r\n,]+/).map(k => k.trim()).filter(Boolean),
    ]);
    const addedCount = newKeys.length - existingKeys.length;
    config.channels[channelKey] = normalizeChannelForSave({
      ...ch,
      key: newKeys[0],
      keys: newKeys,
    });
    rebuildModelMap();
    saveConfig();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, added: addedCount, total: newKeys.length }));
    return true;
  }

  return false;
}

async function handleResponses(req, res, body, requestId) {
  // Override req.url so downstream proxying calls use /v1/chat/completions
  const originalUrl = req.url;
  req.url = '/v1/chat/completions';

  let data;
  try {
    data = JSON.parse(body);
  } catch (err) {
    req.url = originalUrl;
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'Invalid JSON body', type: 'invalid_request' } }));
    return;
  }
  const wantsStream = data.stream === true;
  let messages = convertResponsesInputToMessages(data.input);
  if (data.instructions && !data.previous_response_id) {
    messages.unshift({ role: 'system', content: data.instructions });
  }
  messages = hydrateResponsesMessages(data, messages);
  const chatData = {
    model: data.model,
    messages,
    stream: wantsStream,
  };
  if (data.temperature != null) chatData.temperature = data.temperature;
  if (data.top_p != null) chatData.top_p = data.top_p;
  if (data.max_output_tokens != null) chatData.max_tokens = data.max_output_tokens;
  if (data.max_tokens != null) chatData.max_tokens = data.max_tokens;
  const tools = convertResponsesToolsToOpenAI(data.tools);
  if (tools?.length) chatData.tools = tools;
  if (data.tool_choice) chatData.tool_choice = convertResponsesToolChoiceToOpenAI(data.tool_choice);
  if (data.parallel_tool_calls != null) chatData.parallel_tool_calls = data.parallel_tool_calls;

  if (wantsStream) {
    const chatBody = JSON.stringify(chatData);
    let headersSent = false;
    let errorStatus = 0;
    let errorBody = '';
    let isFirst = true;
    let finalized = false;
    let outputText = '';
    let inputTokens = 0;
    let outputTokens = 0;
    let outputStarted = false;
    let outputKind = '';
    let toolCallId = '';
    let toolItemId = '';
    let toolName = '';
    let toolArguments = '';
    let upstreamSseBuffer = '';
    const toolCallsByIndex = new Map();
    const responseId = 'resp_' + newRequestId();
    const msgId = 'msg_' + newRequestId();
    const modelName = data.model || '';
    const messageItem = () => ({
      type: 'message', id: msgId, role: 'assistant', status: 'completed',
      content: [{ type: 'output_text', text: outputText, annotations: [] }],
    });
    const responseObject = (status = 'completed', error = null) => ({
      id: responseId, object: 'response', created_at: Math.floor(Date.now() / 1000),
      status, error, incomplete_details: null, instructions: data.instructions || null,
      max_output_tokens: data.max_output_tokens ?? null, model: modelName,
      output: status === 'completed' ? [messageItem()] : [], parallel_tool_calls: data.parallel_tool_calls ?? true,
      previous_response_id: data.previous_response_id || null, reasoning: { effort: null, summary: null }, store: false,
      temperature: data.temperature ?? 1, text: { format: { type: 'text' } },
      tool_choice: data.tool_choice || 'auto', tools: Array.isArray(data.tools) ? data.tools : [],
      top_p: data.top_p ?? 1, truncation: 'disabled',
      usage: { input_tokens: inputTokens, input_tokens_details: { cached_tokens: 0 },
        output_tokens: outputTokens, output_tokens_details: { reasoning_tokens: 0 },
        total_tokens: inputTokens + outputTokens },
      user: data.user || null, metadata: data.metadata || {},
    });
    const emit = event => res.write('data: ' + JSON.stringify(event) + '\n\n');
    const startTextOutput = () => {
      if (outputStarted) return;
      outputStarted = true;
      outputKind = 'text';
      emit({ type: 'response.output_item.added', output_index: 0,
        item: { type: 'message', id: msgId, role: 'assistant', status: 'in_progress', content: [] } });
      emit({ type: 'response.content_part.added', item_id: msgId, output_index: 0, content_index: 0,
        part: { type: 'output_text', text: '', annotations: [] } });
    };
    const startToolOutput = (toolCall, index = 0) => {
      outputStarted = true;
      outputKind = 'tool';
      let state = toolCallsByIndex.get(index);
      if (!state) {
        state = {
          callId: toolCall.id || ('call_' + newRequestId()),
          itemId: 'fc_' + newRequestId(),
          name: toolCall.function?.name || '',
          arguments: '',
        };
        toolCallsByIndex.set(index, state);
        emit({ type: 'response.output_item.added', output_index: index,
          item: { type: 'function_call', id: state.itemId, call_id: state.callId,
            name: state.name, arguments: '', status: 'in_progress' } });
      }
      if (toolCall.function?.name) state.name = toolCall.function.name;
      if (index === 0) {
        toolCallId = state.callId;
        toolItemId = state.itemId;
        toolName = state.name;
        toolArguments = state.arguments;
      }
      return state;
    };
    const finalizeCompleted = () => {
      if (finalized) return;
      finalized = true;
      if (outputKind === 'tool') {
        const output = [...toolCallsByIndex.entries()].sort((a, b) => a[0] - b[0]).map(([index, state]) => {
          emit({ type: 'response.function_call_arguments.done', item_id: state.itemId,
            output_index: index, arguments: state.arguments });
          const item = { type: 'function_call', id: state.itemId, call_id: state.callId,
            name: state.name, arguments: state.arguments, status: 'completed' };
          emit({ type: 'response.output_item.done', output_index: index, item });
          return item;
        });
        const response = responseObject('completed');
        response.output = output;
        rememberResponseState(responseId, messages, output);
        emit({ type: 'response.completed', response });
        return;
      }
      startTextOutput();
      emit({ type: 'response.output_text.done', output_index: 0, content_index: 0, text: outputText });
      emit({ type: 'response.content_part.done', output_index: 0, content_index: 0,
        part: { type: 'output_text', text: outputText, annotations: [] } });
      const textItem = messageItem();
      emit({ type: 'response.output_item.done', output_index: 0, item: textItem });
      const response = responseObject('completed');
      rememberResponseState(responseId, messages, [textItem]);
      emit({ type: 'response.completed', response });
    };
    const finalizeFailed = message => {
      if (finalized) return;
      finalized = true;
      const error = { type: 'server_error', code: 'upstream_stream_error', message };
      emit({ type: 'response.failed', response: responseObject('failed', error) });
    };
    const fakeRes = {
      headersSent: false,
      writableEnded: false,
      writeHead(status, headers) {
        if (!headersSent) {
          if (status >= 400) {
            errorStatus = status;
            res.writeHead(status, { 'Content-Type': 'application/json' });
          } else {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache',
              'Connection': 'keep-alive',
            });
          }
          headersSent = true;
        }
        fakeRes.headersSent = true;
      },
      setHeader() { },
      getHeader(name) { return res.getHeader(name); },
      write(chunk) {
        const str = typeof chunk === 'string' ? chunk : chunk.toString();
        if (errorStatus) {
          errorBody += str;
          return;
        }
        upstreamSseBuffer += str;
        const lines = upstreamSseBuffer.split('\n');
        upstreamSseBuffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trimStart();
          if (payload === '[DONE]') {
            finalizeCompleted();
            return;
          }
          try {
            const chatChunk = JSON.parse(payload);
            if (chatChunk?.error || chatChunk?.type === 'error') {
              const errMsg = extractErrorMessage(chatChunk) || 'Upstream stream error';
              if (isFirst) {
                isFirst = false;
                res.write('data: ' + JSON.stringify({
                  type: 'response.created',
                  response: { id: responseId, object: 'response', status: 'in_progress', model: data.model || '', output: [] },
                }) + '\n\n');
              }
              finalizeFailed(errMsg);
              return;
            }
            if (isFirst) {
              isFirst = false;
              res.write('data: ' + JSON.stringify({
                type: 'response.created',
                response: { id: responseId, object: 'response', status: 'in_progress', model: data.model || chatChunk.model || '', output: [] },
              }) + '\n\n');
              emit({ type: 'response.in_progress', response: { ...responseObject('in_progress'), output: [] } });
            }
            const usage = chatChunk.usage;
            if (usage) {
              inputTokens = usage.prompt_tokens || usage.input_tokens || inputTokens;
              outputTokens = usage.completion_tokens || usage.output_tokens || outputTokens;
            }
            const delta = chatChunk.choices?.[0]?.delta;
            if (delta?.content) {
              startTextOutput();
              outputText += delta.content;
              emit({ type: 'response.output_text.delta', item_id: msgId,
                output_index: 0, content_index: 0, delta: delta.content });
            }
            if (Array.isArray(delta?.tool_calls)) {
              for (const toolCall of delta.tool_calls) {
                let index;
                if (Number.isInteger(toolCall.index)) {
                  index = toolCall.index;
                } else if (toolCall.id) {
                  const existing = [...toolCallsByIndex.entries()].find(([, s]) => s.callId === toolCall.id);
                  index = existing ? existing[0] : toolCallsByIndex.size;
                } else {
                  index = Math.max(0, toolCallsByIndex.size - 1);
                }
                const state = startToolOutput(toolCall, index);
                const argsDelta = toolCall.function?.arguments || '';
                if (argsDelta) {
                  state.arguments += argsDelta;
                  if (index === 0) toolArguments = state.arguments;
                  emit({ type: 'response.function_call_arguments.delta', item_id: state.itemId,
                    output_index: index, delta: argsDelta });
                }
              }
            }
          } catch { }
        }
      },
      end(endData) {
        if (endData) fakeRes.write(endData);
        if (errorStatus) {
          let message = errorBody;
          let type = 'upstream_error';
          try {
            const parsed = JSON.parse(errorBody);
            message = extractErrorMessage(parsed) || message;
            const errObj = Array.isArray(parsed) ? parsed[0]?.error : parsed?.error;
            if (errObj?.type || errObj?.status) type = String(errObj.type || errObj.status);
          } catch { }
          if (!res.writableEnded) {
            res.end(JSON.stringify({ error: { message, type, code: errorStatus } }));
          }
          fakeRes.writableEnded = true;
          return;
        }
        if (upstreamSseBuffer.trim()) fakeRes.write('\n');
        if (!finalized && headersSent) {
          if (!isFirst) finalizeCompleted();
          else finalizeFailed('Upstream stream ended without a response');
        } else if (!finalized && !headersSent) {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Upstream stream ended without a response', type: 'upstream_error' } }));
        }
        if (!res.writableEnded) res.end();
        fakeRes.writableEnded = true;
      },
    };
    await handleChatCompletions(req, fakeRes, chatBody, requestId);
    return;
  }

  // Non-streaming
  const chatBody = JSON.stringify(chatData);
  let capturedStatus = 200;
  let capturedBody = '';
  const fakeRes = {
    headersSent: false,
    writableEnded: false,
    writeHead(status) { capturedStatus = status; fakeRes.headersSent = true; },
    setHeader() { },
    getHeader(name) { return res.getHeader(name); },
    write(chunk) { capturedBody += (typeof chunk === 'string' ? chunk : chunk.toString()); },
    end(endData) {
      if (endData) capturedBody += (typeof endData === 'string' ? endData : endData.toString());
      fakeRes.writableEnded = true;
    },
  };
  await handleChatCompletions(req, fakeRes, chatBody, requestId);
  if (capturedStatus >= 400) {
    res.writeHead(capturedStatus, { 'Content-Type': 'application/json' });
    res.end(capturedBody);
    return;
  }
  try {
    const chatResult = JSON.parse(capturedBody);
    const responsesResult = convertChatCompletionToResponsesFormat(chatResult, data.model);
    rememberResponseState(responsesResult.id, messages, responsesResult.output);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(responsesResult));
  } catch {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(capturedBody);
  }
}

async function handleAnthropicMessages(req, res, body, requestId) {
  // Override req.url so downstream proxying calls use /v1/chat/completions
  const originalUrl = req.url;
  req.url = '/v1/chat/completions';

  let data;
  try {
    data = JSON.parse(body);
  } catch (err) {
    req.url = originalUrl;
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Invalid JSON body' } }));
    return;
  }
  const wantsStream = data.stream === true;
  const messages = convertAnthropicMessagesToOpenAIChat(data);
  const chatData = {
    model: data.model,
    messages,
    stream: wantsStream,
  };
  if (data.max_tokens != null) chatData.max_tokens = data.max_tokens;
  if (data.temperature != null) chatData.temperature = data.temperature;
  if (data.top_p != null) chatData.top_p = data.top_p;
  if (data.stop_sequences) chatData.stop = data.stop_sequences;
  if (data.thinking) chatData.thinking = data.thinking;
  if (Array.isArray(data.tools)) {
    chatData.tools = data.tools.map(tool => ({
      type: 'function',
      function: {
        name: tool.name || '',
        description: tool.description || '',
        parameters: tool.input_schema || { type: 'object', properties: {} },
      },
    }));
  }
  if (data.tool_choice) {
    if (data.tool_choice.type === 'auto') chatData.tool_choice = 'auto';
    else if (data.tool_choice.type === 'none') chatData.tool_choice = 'none';
    else if (data.tool_choice.type === 'any') chatData.tool_choice = 'required';
    else if (data.tool_choice.type === 'tool' && data.tool_choice.name) {
      chatData.tool_choice = { type: 'function', function: { name: data.tool_choice.name } };
    }
  }

  if (wantsStream) {
    const chatBody = JSON.stringify(chatData);
    let headersSent = false;
    let errorStatus = 0;
    let errorBody = '';
    let sseBuffer = '';
    let started = false;
    let finished = false;
    let blockIndex = -1;          // current Anthropic content block index
    let blockType = null;         // 'text' | 'tool_use' | null
    const toolBlocks = new Map(); // OpenAI tool_call index -> Anthropic block index
    let stopReason = null;
    let inputTokens = 0;
    let outputTokens = 0;
    const sse = (event, obj) => res.write(`event: ${event}\ndata: ${JSON.stringify(obj)}\n\n`);
    const closeBlock = () => {
      if (blockType) sse('content_block_stop', { type: 'content_block_stop', index: blockIndex });
      blockType = null;
    };
    const ensureStarted = chatChunk => {
      if (started) return;
      started = true;
      sse('message_start', { type: 'message_start', message: {
        id: (chatChunk?.id || '').replace('chatcmpl-', 'msg_') || ('msg_' + newRequestId()),
        type: 'message', role: 'assistant', model: data.model || chatChunk?.model || '',
        content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      } });
      sse('ping', { type: 'ping' });
    };
    const finish = () => {
      if (finished || !started) return;
      finished = true;
      closeBlock();
      sse('message_delta', { type: 'message_delta',
        delta: { stop_reason: stopReason || (toolBlocks.size ? 'tool_use' : 'end_turn'), stop_sequence: null },
        usage: { input_tokens: inputTokens, output_tokens: outputTokens } });
      sse('message_stop', { type: 'message_stop' });
    };
    const handleChunk = chatChunk => {
      ensureStarted(chatChunk);
      const usage = chatChunk.usage;
      if (usage) {
        inputTokens = usage.prompt_tokens || usage.input_tokens || inputTokens;
        outputTokens = usage.completion_tokens || usage.output_tokens || outputTokens;
      }
      const choice = chatChunk.choices?.[0];
      const delta = choice?.delta;
      if (delta?.content) {
        if (blockType !== 'text') {
          closeBlock();
          blockIndex += 1; blockType = 'text';
          sse('content_block_start', { type: 'content_block_start', index: blockIndex, content_block: { type: 'text', text: '' } });
        }
        sse('content_block_delta', { type: 'content_block_delta', index: blockIndex, delta: { type: 'text_delta', text: delta.content } });
      }
      if (Array.isArray(delta?.tool_calls)) {
        for (const toolCall of delta.tool_calls) {
          const tcIndex = Number.isInteger(toolCall.index) ? toolCall.index : toolBlocks.size;
          if (!toolBlocks.has(tcIndex)) {
            closeBlock();
            blockIndex += 1; blockType = 'tool_use';
            toolBlocks.set(tcIndex, blockIndex);
            sse('content_block_start', { type: 'content_block_start', index: blockIndex, content_block: {
              type: 'tool_use', id: toolCall.id || ('toolu_' + newRequestId()), name: toolCall.function?.name || '', input: {},
            } });
          }
          const args = toolCall.function?.arguments || '';
          if (args) {
            sse('content_block_delta', { type: 'content_block_delta', index: toolBlocks.get(tcIndex),
              delta: { type: 'input_json_delta', partial_json: args } });
          }
        }
      }
      if (choice?.finish_reason) {
        if (choice.finish_reason === 'length') stopReason = 'max_tokens';
        else if (choice.finish_reason === 'tool_calls' || toolBlocks.size) stopReason = 'tool_use';
        else stopReason = 'end_turn';
      }
    };
    const fakeRes = {
      headersSent: false,
      writableEnded: false,
      writeHead(status, headers) {
        if (!headersSent) {
          if (status >= 400) {
            errorStatus = status;
            res.writeHead(status, { 'Content-Type': 'application/json' });
          } else {
            res.writeHead(200, {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache',
              'Connection': 'keep-alive',
            });
          }
          headersSent = true;
        }
        fakeRes.headersSent = true;
      },
      setHeader() { },
      getHeader(name) { return res.getHeader(name); },
      write(chunk) {
        const str = typeof chunk === 'string' ? chunk : chunk.toString();
        if (errorStatus) { errorBody += str; return; }
        sseBuffer += str;
        const lines = sseBuffer.split('\n');
        sseBuffer = lines.pop() || '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const payload = trimmed.slice(5).trimStart();
          if (payload === '[DONE]') { finish(); continue; }
          try { handleChunk(JSON.parse(payload)); } catch { }
        }
      },
      end(endData) {
        if (endData) fakeRes.write(endData);
        if (errorStatus) {
          let message = errorBody;
          let type = 'api_error';
          try {
            const e = JSON.parse(errorBody);
            message = extractErrorMessage(e) || message;
            const errObj = Array.isArray(e) ? e[0]?.error : e?.error;
            type = errObj?.type || errObj?.status || type;
          } catch { }
          if (!res.writableEnded) res.end(JSON.stringify({ type: 'error', error: { type, message } }));
        } else {
          if (sseBuffer.trim()) fakeRes.write('\n');
          finish();
          if (!res.writableEnded) res.end();
        }
        fakeRes.writableEnded = true;
      },
    };
    await handleChatCompletions(req, fakeRes, chatBody, requestId);
    return;
  }

  // Non-streaming
  const chatBody = JSON.stringify(chatData);
  let capturedStatus = 200;
  let capturedBody = '';
  const fakeRes = {
    headersSent: false,
    writableEnded: false,
    writeHead(status) { capturedStatus = status; fakeRes.headersSent = true; },
    setHeader() { },
    getHeader(name) { return res.getHeader(name); },
    write(chunk) { capturedBody += (typeof chunk === 'string' ? chunk : chunk.toString()); },
    end(endData) {
      if (endData) capturedBody += (typeof endData === 'string' ? endData : endData.toString());
      fakeRes.writableEnded = true;
    },
  };
  await handleChatCompletions(req, fakeRes, chatBody, requestId);
  if (capturedStatus >= 400) {
    try {
      const errData = JSON.parse(capturedBody);
      res.writeHead(capturedStatus, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        type: 'error',
        error: { type: errData.error?.type || 'api_error', message: errData.error?.message || 'Unknown error' },
      }));
    } catch {
      res.writeHead(capturedStatus, { 'Content-Type': 'application/json' });
      res.end(capturedBody);
    }
    return;
  }
  try {
    const chatResult = JSON.parse(capturedBody);
    const anthropicResult = convertOpenAIChatResultToAnthropicMessages(chatResult, data.model);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(anthropicResult));
  } catch (err) {
    console.error('Failed to parse chat completion for Anthropic converter:', err.message, 'Captured Body:', capturedBody);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(capturedBody);
  }
}


export {
  handleChatCompletions,
  handleModels,
  handleConfigAPI,
  handleResponses,
  handleAnthropicMessages,
};
