import http from 'node:http';
import https from 'node:https';
import { channelKeyCursors } from './state.mjs';
import {
  writeGatewayLog, logRequest, responseLogFields, requestLogOptions,
  extractResponseLogDetails, extractTokenUsageDetails, truncateText, newRequestId,
  fingerprintKey,
} from './logger.mjs';
import {
  stripModelPrefix, normalizeOpenAIFinishReason,
  convertOpenAIChatToAnthropic, convertAnthropicResponseToOpenAI, getAnthropicBetaHeader,
  shouldBufferNonStreamResponse, captureThoughtSignaturesFromRawResponse,
} from './format-converters.mjs';
import {
  getChannelKeys, getActiveChannelKeys,
  classifyUpstreamKeyFailure, disableUpstreamChannelKey,
} from './config.mjs';
import { resolveKeyProxy, applyProxyOptions } from './key-proxy.mjs';

function handleSelectedKeyFailure(channel, channelKey, selectedKey, statusCode, errorMessage = '') {
  const verdict = classifyUpstreamKeyFailure(statusCode, errorMessage);
  if (!verdict.disable || !selectedKey?.key || !channelKey) return verdict;
  if (disableUpstreamChannelKey(channelKey, selectedKey.key, {
    status: verdict.status,
    reason: verdict.reason,
    error: errorMessage,
  })) {
    writeGatewayLog('upstream_key_disabled', {
      channelKey,
      channel: channel.name,
      upstreamKeyFingerprint: selectedKey.fingerprint,
      statusCode: verdict.status,
      errorMessage,
      reason: verdict.reason,
    });
  }
  return verdict;
}

function selectChannelKey(channel = {}, channelKey = '', excludedKeys = new Set()) {
  const allKeys = getChannelKeys(channel);
  const excluded = excludedKeys instanceof Set ? excludedKeys : new Set(excludedKeys || []);
  const activeKeys = getActiveChannelKeys(channel).filter(key => !excluded.has(key));
  if (allKeys.length === 0 || activeKeys.length === 0) return { key: '', index: -1, count: allKeys.length, fingerprint: '' };
  let selectedKey;
  let index = 0;
  if (channel.key_strategy === 'sticky') {
    selectedKey = activeKeys[0];
  } else {
    const cursorKey = channelKey || channel.name || channel.base_url || 'default';
    const cursor = channelKeyCursors.get(cursorKey) || 0;
    index = cursor % activeKeys.length;
    channelKeyCursors.set(cursorKey, (cursor + 1) % activeKeys.length);
    selectedKey = activeKeys[index];
  }
  const allIndex = allKeys.indexOf(selectedKey);
  return {
    key: selectedKey,
    index: allIndex >= 0 ? allIndex : index,
    count: allKeys.length,
    fingerprint: fingerprintKey(selectedKey, channelKey || channel.name || ''),
  };
}

function hasUntriedActiveKey(channel = {}, attemptedKeys = new Set()) {
  const attempted = attemptedKeys instanceof Set ? attemptedKeys : new Set(attemptedKeys || []);
  return getActiveChannelKeys(channel).some(key => !attempted.has(key));
}

function shouldRetryWithAnotherKey(verdict = {}, channel = {}, attemptedKeys = new Set()) {
  return Boolean(verdict.disable || verdict.retry) && hasUntriedActiveKey(channel, attemptedKeys);
}

function parseSseLeadingErrorChunk(text = '') {
  for (const line of String(text).split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) continue;
    const payload = trimmed.slice(5).trimStart();
    if (!payload || payload === '[DONE]') continue;
    try {
      const parsed = JSON.parse(payload);
      if (parsed && typeof parsed === 'object' && parsed.error) {
        const err = typeof parsed.error === 'object' && parsed.error ? parsed.error : { message: String(parsed.error) };
        const status = Number(err.code) || (err.type === 'promotion_blocked' || err.type === 'limit_exceeded' || err.type === 'insufficient_balance' ? 429 : 500);
        return {
          status: status >= 400 && status < 600 ? status : 500,
          message: String(err.message || err.type || 'Upstream SSE error'),
          body: JSON.stringify({ error: err }),
        };
      }
      return null;
    } catch {
      return null;
    }
  }
  return undefined;
}

async function proxyRequest(channel, req, res, body, modelName = '', requestId = '', logContext = {}, channelKey = '', attemptedKeys = new Set()) {
  const reqPath = req.url.startsWith('/v1/') ? req.url.slice(3) : req.url;
  // A channel may send OpenAI-compatible chat requests to a custom path instead of /chat/completions.
  const fullUrl = channel.endpoint_suffix && reqPath.split('?')[0] === '/chat/completions'
    ? `${channel.base_url.replace(/\/+$/, '')}${channel.endpoint_suffix}`
    : `${channel.base_url}${reqPath}`;
  const requestedBuffering = shouldBufferNonStreamResponse(channelKey, modelName);

  // Anthropic-style `thinking` (passed through from /v1/messages) is not an OpenAI chat field; strict upstreams reject it.
  if (req.url.startsWith('/v1/chat/completions') && body && body.includes('"thinking"')) {
    try {
      const parsedBody = JSON.parse(body);
      if (parsedBody.thinking !== undefined) {
        delete parsedBody.thinking;
        body = JSON.stringify(parsedBody);
      }
    } catch {}
  }

  const trackUsage = ['google', 'tracerml'].includes(channelKey) && reqPath.split('?')[0] === '/chat/completions';
  let originalBody;
  if (trackUsage && body && !logContext.skipUsageOption) {
    try {
      const chat = JSON.parse(body);
      if (chat.stream === true && chat.stream_options?.include_usage == null) {
        originalBody = body;
        chat.stream_options = {...chat.stream_options, include_usage: true};
        body = JSON.stringify(chat);
      }
    } catch {}
  }

  const headers = {};
  if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
  if (req.headers['accept']) headers['accept'] = req.headers['accept'];
  const selectedKey = selectChannelKey(channel, channelKey, attemptedKeys);
  if (!selectedKey.key) throw new Error('渠道没有可用 Key，请在管理面板恢复或导入 Key');
  attemptedKeys.add(selectedKey.key);
  logContext.upstreamKeyFingerprint = selectedKey.fingerprint;
  logContext.upstreamKeyIndex = selectedKey.index;
  const keyProxyUrl = resolveKeyProxy(channel, selectedKey.fingerprint, selectedKey.key);
  if (keyProxyUrl) logContext.upstreamKeyProxy = keyProxyUrl;
  headers['authorization'] = `Bearer ${selectedKey.key}`;
  headers['content-length'] = body ? Buffer.byteLength(body) : 0;

  return new Promise((resolve, reject) => {
    const parsed = new URL(fullUrl);
    const options = {
      hostname: parsed.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: req.method,
      headers,
      timeout: 480000,
      _targetProtocol: parsed.protocol,
    };
    applyProxyOptions(options, keyProxyUrl);

    const transport = parsed.protocol === 'https:' ? https : http;
    let responseData = '';
    const startedAt = Date.now();
    writeGatewayLog('upstream_request', {
      requestId,
      model: modelName || 'unknown',
      channel: channel.name,
      clientIp: logContext.clientIp,
      requestedModel: logContext.requestedModel,
      upstreamHost: parsed.host,
      upstreamPath: parsed.pathname,
      method: req.method,
      requestBytes: Buffer.byteLength(body || ''),
      inputContent: logContext.inputContent,
      ...(requestedBuffering ? { bufferNonStream: true } : {}),
      upstreamKeyIndex: selectedKey.index,
      upstreamKeyCount: selectedKey.count,
      upstreamKeyFingerprint: selectedKey.fingerprint,
      ...(keyProxyUrl ? { upstreamKeyProxy: keyProxyUrl } : {}),
    });

    const proxy = transport.request(options, (proxyRes) => {
      let bufferResponse = requestedBuffering || proxyRes.statusCode >= 400;
      const isEventStream = String(proxyRes.headers['content-type'] || '').toLowerCase().includes('text/event-stream');
      let awaitingFirstSseEvent = !bufferResponse && isEventStream && reqPath.split('?')[0] === '/chat/completions';
      let sseLeadingError = null;
      const flushStreamStart = (initialData = '') => {
        if (!res.headersSent) {
          const responseHeaders = { ...proxyRes.headers };
          if (isEventStream && responseHeaders['content-length']) {
            delete responseHeaders['content-length'];
          }
          res.writeHead(proxyRes.statusCode, responseHeaders);
        }
        if (initialData) res.write(initialData);
      };
      if (!bufferResponse && !awaitingFirstSseEvent) {
        flushStreamStart();
      }
      proxyRes.on('data', chunk => {
        const textChunk = chunk.toString();
        responseData += textChunk;
        if (awaitingFirstSseEvent) {
          if (responseData.length <= 16384) {
            const inspected = parseSseLeadingErrorChunk(responseData);
            if (inspected === undefined) {
              return;
            }
            awaitingFirstSseEvent = false;
            if (inspected) {
              sseLeadingError = inspected;
              bufferResponse = true;
              return;
            }
          } else {
            awaitingFirstSseEvent = false;
          }
          flushStreamStart(responseData);
          return;
        }
        if (!bufferResponse) {
          res.write(chunk);
        }
      });

      proxyRes.on('end', () => {
        if (truncatedAbort) return;
        if (awaitingFirstSseEvent) {
          awaitingFirstSseEvent = false;
          const inspected = parseSseLeadingErrorChunk(responseData);
          if (inspected) {
            sseLeadingError = inspected;
            bufferResponse = true;
          } else {
            flushStreamStart(responseData);
          }
        }
        captureThoughtSignaturesFromRawResponse(responseData);
        // Retry only a rejected option, before any bytes reach the client.
        if (originalBody && !res.headersSent && [400,422].includes(proxyRes.statusCode) && /include_?usage|stream_?options/i.test(responseData)) {
          const retryKeys = new Set(attemptedKeys);
          retryKeys.delete(selectedKey.key);
          return proxyRequest(channel, req, res, originalBody, modelName, requestId, {...logContext, skipUsageOption:true}, channelKey, retryKeys).then(resolve,reject);
        }
        const responseDetails = extractResponseLogDetails(responseData, trackUsage && proxyRes.statusCode === 200 && !sseLeadingError ? body : undefined);
        if (logContext.autoTruncateEnabled
          && logContext.autoTruncateMarker
          && responseData.includes(logContext.autoTruncateMarker)) {
          logContext.autoTruncated = true;
        }
        const errorMessage = sseLeadingError?.message || responseDetails.errorMessage || '';
        const tokens = responseDetails.totalTokens;

        if (proxyRes.statusCode < 400 && !errorMessage) {
          logRequest(modelName || 'unknown', channel.name, tokens, true, requestLogOptions(logContext, requestId, null, { ...responseDetails, statusCode: proxyRes.statusCode }));
          writeGatewayLog('request_complete', responseLogFields(logContext, {
            requestId,
            model: modelName || 'unknown',
            channel: channel.name,
            statusCode: proxyRes.statusCode,
            durationMs: Date.now() - startedAt,
            tokens,
            tokenSource: responseDetails.tokenSource,
            inputTokens: responseDetails.inputTokens,
            outputTokens: responseDetails.outputTokens,
            totalTokens: responseDetails.totalTokens,
            cacheCreationInputTokens: responseDetails.cacheCreationInputTokens,
            cacheReadInputTokens: responseDetails.cacheReadInputTokens,
            upstreamKeyIndex: selectedKey.index,
            upstreamKeyCount: selectedKey.count,
            upstreamKeyFingerprint: selectedKey.fingerprint,
            outputContent: responseDetails.outputContent,
          }));
          if (bufferResponse && !res.headersSent) {
            const responseHeaders = { ...proxyRes.headers };
            delete responseHeaders['transfer-encoding'];
            responseHeaders['content-length'] = Buffer.byteLength(responseData);
            res.writeHead(proxyRes.statusCode, responseHeaders);
            res.end(responseData);
          } else if (!res.writableEnded) {
            // Some OpenAI-compatible upstreams (e.g. Thesys OpenUI Gateway) close the SSE
            // stream after finish_reason without emitting `data: [DONE]`, which strict SSE
            // clients (such as lm-detector) treat as an incomplete stream.
            if (isEventStream && reqPath.split('?')[0] === '/chat/completions' && !/^\s*data:\s*\[DONE\]\s*$/m.test(responseData)) {
              const prefix = responseData.endsWith('\n\n') ? '' : (responseData.endsWith('\n') ? '\n' : '\n\n');
              res.write(`${prefix}data: [DONE]\n\n`);
            }
            res.end();
          }
        } else {
          const finalStatusCode = sseLeadingError ? sseLeadingError.status : proxyRes.statusCode;
          const finalErrorMessage = errorMessage || `HTTP ${finalStatusCode}`;
          const verdict = handleSelectedKeyFailure(channel, channelKey, selectedKey, finalStatusCode, finalErrorMessage);
          logRequest(modelName || 'unknown', channel.name, 0, false, requestLogOptions(logContext, requestId, finalErrorMessage, { ...responseDetails, statusCode: finalStatusCode }));
          writeGatewayLog('request_complete', responseLogFields(logContext, {
            requestId,
            model: modelName || 'unknown',
            channel: channel.name,
            statusCode: finalStatusCode,
            durationMs: Date.now() - startedAt,
            tokens: responseDetails.totalTokens,
            inputTokens: responseDetails.inputTokens,
            outputTokens: responseDetails.outputTokens,
            totalTokens: responseDetails.totalTokens,
            cacheCreationInputTokens: responseDetails.cacheCreationInputTokens,
            cacheReadInputTokens: responseDetails.cacheReadInputTokens,
            upstreamKeyIndex: selectedKey.index,
            upstreamKeyCount: selectedKey.count,
            upstreamKeyFingerprint: selectedKey.fingerprint,
            outputContent: responseDetails.outputContent,
            errorMessage: finalErrorMessage,
            responseBody: truncateText(responseData),
          }));
          if (bufferResponse && !res.headersSent && shouldRetryWithAnotherKey(verdict, channel, attemptedKeys)) {
            proxyRequest(channel, req, res, body, modelName, requestId, logContext, channelKey, attemptedKeys)
              .then(resolve, reject);
            return;
          }
          if (bufferResponse && !res.headersSent) {
            if (sseLeadingError) {
              const outBody = sseLeadingError.body;
              res.writeHead(finalStatusCode, {
                'content-type': 'application/json; charset=utf-8',
                'content-length': Buffer.byteLength(outBody),
              });
              res.end(outBody);
            } else {
              const responseHeaders = { ...proxyRes.headers };
              delete responseHeaders['transfer-encoding'];
              responseHeaders['content-length'] = Buffer.byteLength(responseData);
              res.writeHead(proxyRes.statusCode, responseHeaders);
              res.end(responseData);
            }
          } else if (!res.writableEnded) {
            res.end();
          }
        }

        resolve();
      });

      proxyRes.on('error', (err) => {
        if (truncatedAbort) return;
        logRequest(modelName || 'unknown', channel.name, 0, false, requestLogOptions(logContext, requestId, err.message, { statusCode: 502 }));
        writeGatewayLog('request_complete', responseLogFields(logContext, {
          requestId,
          model: modelName || 'unknown',
          channel: channel.name,
          statusCode: 502,
          durationMs: Date.now() - startedAt,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          errorMessage: err.message,
          upstreamKeyIndex: selectedKey.index,
          upstreamKeyCount: selectedKey.count,
          upstreamKeyFingerprint: selectedKey.fingerprint,
        }));
        if (!res.headersSent && hasUntriedActiveKey(channel, attemptedKeys)) {
          proxyRequest(channel, req, res, body, modelName, requestId, logContext, channelKey, attemptedKeys)
            .then(resolve, reject);
          return;
        }
        reject(err);
      });
    });

    let truncatedAbort = false;
    res.setUpstreamAbort?.(() => {
      if (truncatedAbort) return;
      truncatedAbort = true;
      logRequest(modelName || 'unknown', channel.name, 0, true, requestLogOptions(logContext, requestId, null, { statusCode: 200 }));
      writeGatewayLog('request_complete', responseLogFields(logContext, {
        requestId,
        model: modelName || 'unknown',
        channel: channel.name,
        statusCode: 200,
        durationMs: Date.now() - startedAt,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        outputContent: truncateText(responseData),
        upstreamAborted: true,
        upstreamKeyIndex: selectedKey.index,
        upstreamKeyCount: selectedKey.count,
        upstreamKeyFingerprint: selectedKey.fingerprint,
      }));
      proxy.destroy();
      resolve();
    });

    proxy.on('socket', (socket) => {
      socket.setKeepAlive(true, 10000);
    });

    proxy.on('error', (err) => {
      if (truncatedAbort) return;
      logRequest(modelName || 'unknown', channel.name, 0, false, requestLogOptions(logContext, requestId, err.message, { statusCode: 502 }));
      writeGatewayLog('request_complete', responseLogFields(logContext, {
        requestId,
        model: modelName || 'unknown',
        channel: channel.name,
        statusCode: 502,
        durationMs: Date.now() - startedAt,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        errorMessage: err.message,
        upstreamKeyIndex: selectedKey.index,
        upstreamKeyCount: selectedKey.count,
        upstreamKeyFingerprint: selectedKey.fingerprint,
      }));
      if (!res.headersSent && hasUntriedActiveKey(channel, attemptedKeys)) {
        proxyRequest(channel, req, res, body, modelName, requestId, logContext, channelKey, attemptedKeys)
          .then(resolve, reject);
        return;
      }
      reject(err);
    });

    proxy.on('timeout', () => {
      logRequest(modelName || 'unknown', channel.name, 0, false, requestLogOptions(logContext, requestId, 'timeout', { statusCode: 504 }));
      writeGatewayLog('request_complete', responseLogFields(logContext, {
        requestId,
        model: modelName || 'unknown',
        channel: channel.name,
        statusCode: 504,
        durationMs: Date.now() - startedAt,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        errorMessage: 'timeout',
        upstreamKeyIndex: selectedKey.index,
        upstreamKeyCount: selectedKey.count,
        upstreamKeyFingerprint: selectedKey.fingerprint,
      }));
      proxy.destroy();
      if (!res.headersSent && hasUntriedActiveKey(channel, attemptedKeys)) {
        proxyRequest(channel, req, res, body, modelName, requestId, logContext, channelKey, attemptedKeys)
          .then(resolve, reject);
        return;
      }
      reject(new Error('timeout'));
    });

    if (body) proxy.write(body);
    proxy.end();
  });
}

async function proxyAnthropicChatRequest(channel, req, res, data, upstreamModel = '', requestedModel = '', requestId = '', logContext = {}, channelKey = '', attemptedKeys = new Set()) {
  const parsedBase = new URL(channel.base_url);
  const fullUrl = `${channel.base_url.replace(/\/$/, '')}/messages`;
  const parsed = new URL(fullUrl);
  const anthropicPayload = convertOpenAIChatToAnthropic(data, stripModelPrefix(upstreamModel, channelKey), channel);
  const wantsStream = data.stream === true;
  if (wantsStream) anthropicPayload.stream = true;
  const body = JSON.stringify(anthropicPayload);
  const startedAt = Date.now();
  const selectedKey = selectChannelKey(channel, channelKey, attemptedKeys);
  if (!selectedKey.key) throw new Error('渠道没有可用 Key，请在管理面板恢复或导入 Key');
  attemptedKeys.add(selectedKey.key);
  logContext.upstreamKeyFingerprint = selectedKey.fingerprint;
  logContext.upstreamKeyIndex = selectedKey.index;
  const keyProxyUrl = resolveKeyProxy(channel, selectedKey.fingerprint, selectedKey.key);
  if (keyProxyUrl) logContext.upstreamKeyProxy = keyProxyUrl;

  const headers = {
    'content-type': 'application/json',
    'accept': 'application/json',
    'x-api-key': selectedKey.key,
    'anthropic-version': channel.anthropic_version || '2023-06-01',
    'content-length': Buffer.byteLength(body),
  };
  const anthropicBeta = getAnthropicBetaHeader(channel);
  if (anthropicBeta) headers['anthropic-beta'] = anthropicBeta;

  return new Promise((resolve, reject) => {
    const options = {
      hostname: parsed.hostname || parsedBase.hostname,
      port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
      path: parsed.pathname + parsed.search,
      method: 'POST',
      headers,
      timeout: 480000,
      _targetProtocol: parsed.protocol,
    };
    applyProxyOptions(options, keyProxyUrl);

    const transport = parsed.protocol === 'https:' ? https : http;
    let responseData = '';
    let streamBuffer = '';
    let streamFinishReason = 'stop';
    let streamInputTokens = 0;
    let streamOutputTokens = 0;
    let streamCacheCreationInputTokens = 0;
    let streamCacheReadInputTokens = 0;
    let streamOutputContent = '';
    const streamToolBlocks = new Map();
    const streamId = `chatcmpl-${requestId || newRequestId()}`;
    const streamCreated = Math.floor(Date.now() / 1000);

    function writeOpenAIStreamChunk(content = '', finishReason = null, extraDelta = null) {
      const delta = extraDelta || (content ? { content } : {});
      const chunk = {
        id: streamId,
        object: 'chat.completion.chunk',
        created: streamCreated,
        model: requestedModel || upstreamModel,
        choices: [
          {
            index: 0,
            delta,
            finish_reason: finishReason ? normalizeOpenAIFinishReason(finishReason) : null,
          },
        ],
      };
      res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    }

    writeGatewayLog('upstream_request', {
      requestId,
      model: upstreamModel || 'unknown',
      channel: channel.name,
      clientIp: logContext.clientIp,
      requestedModel: logContext.requestedModel || requestedModel,
      upstreamHost: parsed.host,
      upstreamPath: parsed.pathname,
      method: 'POST',
      requestBytes: Buffer.byteLength(body),
      inputContent: logContext.inputContent,
      format: 'anthropic',
      upstreamKeyIndex: selectedKey.index,
      upstreamKeyCount: selectedKey.count,
      upstreamKeyFingerprint: selectedKey.fingerprint,
      ...(keyProxyUrl ? { upstreamKeyProxy: keyProxyUrl } : {}),
    });

    const proxy = transport.request(options, (proxyRes) => {
      const contentType = String(proxyRes.headers['content-type'] || '').toLowerCase();
      const isEventStream = contentType.includes('text/event-stream');
      if (wantsStream && proxyRes.statusCode < 400) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          'Connection': 'keep-alive',
        });
      }

      proxyRes.on('data', (chunk) => {
        const chunkStr = chunk.toString();
        if (!wantsStream || proxyRes.statusCode >= 400 || !isEventStream) {
          responseData += chunkStr;
          return;
        }

        streamBuffer += chunkStr;
        const lines = streamBuffer.split('\n');
        streamBuffer = lines.pop() || '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith('data: ')) continue;
          const payload = line.slice(6);
          if (!payload || payload === '[DONE]') continue;
          try {
            const eventData = JSON.parse(payload);
            if (eventData.type === 'message_start') {
              const usage = extractTokenUsageDetails(eventData.message);
              streamInputTokens = usage.inputTokens || 0;
              streamCacheCreationInputTokens = usage.cacheCreationInputTokens || 0;
              streamCacheReadInputTokens = usage.cacheReadInputTokens || 0;
              writeOpenAIStreamChunk('');
            } else if (eventData.type === 'content_block_start') {
              const block = eventData.content_block || {};
              if (block.type === 'tool_use' && block.name) {
                const index = Number.isInteger(eventData.index) ? eventData.index : streamToolBlocks.size;
                streamToolBlocks.set(eventData.index, index);
                writeOpenAIStreamChunk('', null, {
                  tool_calls: [{
                    index,
                    id: block.id || `call_${newRequestId()}`,
                    type: 'function',
                    function: {
                      name: block.name,
                      arguments: '',
                    },
                  }],
                });
              }
            } else if (eventData.type === 'content_block_delta') {
              const text = eventData.delta?.text || '';
              if (text) {
                streamOutputContent += text;
                writeOpenAIStreamChunk(text);
              }
              const partialJson = eventData.delta?.partial_json || '';
              if (partialJson) {
                const index = streamToolBlocks.get(eventData.index) ?? (Number.isInteger(eventData.index) ? eventData.index : 0);
                writeOpenAIStreamChunk('', null, {
                  tool_calls: [{
                    index,
                    function: {
                      arguments: partialJson,
                    },
                  }],
                });
              }
            } else if (eventData.type === 'message_delta') {
              streamFinishReason = eventData.delta?.stop_reason || streamFinishReason;
              streamOutputTokens = eventData.usage?.output_tokens || streamOutputTokens;
            }
          } catch (err) {
            writeGatewayLog('anthropic_stream_parse_error', {
              requestId,
              model: upstreamModel || 'unknown',
              channel: channel.name,
              error: err.message,
              line: truncateText(line),
            });
          }
        }
      });

      proxyRes.on('end', () => {
        if (wantsStream && proxyRes.statusCode < 400) {
          if (!isEventStream) {
            try {
              const anthropicData = JSON.parse(responseData);
              const openAIData = convertAnthropicResponseToOpenAI(anthropicData, requestedModel || upstreamModel);
              const content = openAIData.choices?.[0]?.message?.content || '';
              if (content) writeOpenAIStreamChunk(content);
              writeOpenAIStreamChunk('', openAIData.choices?.[0]?.finish_reason || streamFinishReason);
              res.write('data: [DONE]\n\n');
              res.end();
              const usageDetails = extractTokenUsageDetails(openAIData);
              const tokens = usageDetails.totalTokens;
              logRequest(upstreamModel || requestedModel || 'unknown', channel.name, tokens, true, requestLogOptions(logContext, requestId, null, { ...usageDetails, statusCode: proxyRes.statusCode }));
              writeGatewayLog('request_complete', responseLogFields(logContext, {
                requestId,
                model: upstreamModel || 'unknown',
                channel: channel.name,
                requestedModel,
                statusCode: proxyRes.statusCode,
                durationMs: Date.now() - startedAt,
                tokens,
                ...usageDetails,
                upstreamKeyIndex: selectedKey.index,
                upstreamKeyCount: selectedKey.count,
                upstreamKeyFingerprint: selectedKey.fingerprint,
                outputContent: truncateText(content),
                format: 'anthropic_stream_json_fallback',
              }));
              resolve();
            } catch (err) {
              logRequest(upstreamModel || requestedModel || 'unknown', channel.name, 0, false, requestLogOptions(logContext, requestId, err.message, { statusCode: 502 }));
              writeGatewayLog('request_complete', responseLogFields(logContext, {
                requestId,
                model: upstreamModel || 'unknown',
                channel: channel.name,
                requestedModel,
                statusCode: 502,
                durationMs: Date.now() - startedAt,
                inputTokens: 0,
                outputTokens: 0,
                totalTokens: 0,
                errorMessage: err.message,
                responseBody: truncateText(responseData),
              }));
              reject(err);
            }
            return;
          }

          writeOpenAIStreamChunk('', streamFinishReason);
          res.write('data: [DONE]\n\n');
          res.end();
          const tokens = streamInputTokens + streamOutputTokens;
          logRequest(upstreamModel || requestedModel || 'unknown', channel.name, tokens, true, requestLogOptions(logContext, requestId, null, {
            cacheCreationInputTokens: streamCacheCreationInputTokens,
            cacheReadInputTokens: streamCacheReadInputTokens,
            inputTokens: streamInputTokens,
            outputTokens: streamOutputTokens,
            statusCode: proxyRes.statusCode,
          }));
          writeGatewayLog('request_complete', responseLogFields(logContext, {
            requestId,
            model: upstreamModel || 'unknown',
            channel: channel.name,
            requestedModel,
            statusCode: proxyRes.statusCode,
            durationMs: Date.now() - startedAt,
            tokens,
            inputTokens: streamInputTokens,
            outputTokens: streamOutputTokens,
            totalTokens: tokens,
            cacheCreationInputTokens: streamCacheCreationInputTokens,
            cacheReadInputTokens: streamCacheReadInputTokens,
            upstreamKeyIndex: selectedKey.index,
            upstreamKeyCount: selectedKey.count,
            upstreamKeyFingerprint: selectedKey.fingerprint,
            outputContent: truncateText(streamOutputContent),
            format: 'anthropic_stream',
          }));
          resolve();
          return;
        }

        if (proxyRes.statusCode >= 400) {
          const responseDetails = extractResponseLogDetails(responseData);
          const errorMessage = responseDetails.errorMessage || `HTTP ${proxyRes.statusCode}`;
          const verdict = handleSelectedKeyFailure(channel, channelKey, selectedKey, proxyRes.statusCode, errorMessage);
          logRequest(upstreamModel || requestedModel || 'unknown', channel.name, 0, false, requestLogOptions(logContext, requestId, errorMessage, { ...responseDetails, statusCode: proxyRes.statusCode }));
          writeGatewayLog('request_complete', responseLogFields(logContext, {
            requestId,
            model: upstreamModel || 'unknown',
            channel: channel.name,
            requestedModel,
            statusCode: proxyRes.statusCode,
            durationMs: Date.now() - startedAt,
            tokens: responseDetails.totalTokens,
            inputTokens: responseDetails.inputTokens,
            outputTokens: responseDetails.outputTokens,
            totalTokens: responseDetails.totalTokens,
            outputContent: responseDetails.outputContent,
            errorMessage,
            responseBody: truncateText(responseData),
            upstreamKeyIndex: selectedKey.index,
            upstreamKeyCount: selectedKey.count,
            upstreamKeyFingerprint: selectedKey.fingerprint,
          }));
          if (!res.headersSent && shouldRetryWithAnotherKey(verdict, channel, attemptedKeys)) {
            proxyAnthropicChatRequest(channel, req, res, data, upstreamModel, requestedModel, requestId, logContext, channelKey, attemptedKeys)
              .then(resolve, reject);
            return;
          }
          res.writeHead(proxyRes.statusCode, { 'Content-Type': 'application/json' });
          res.end(responseData);
          resolve();
          return;
        }

        try {
          const anthropicData = JSON.parse(responseData);
          const openAIData = convertAnthropicResponseToOpenAI(anthropicData, requestedModel || upstreamModel);
          const usageDetails = extractTokenUsageDetails(openAIData);
          const tokens = usageDetails.totalTokens;
          logRequest(upstreamModel || requestedModel || 'unknown', channel.name, tokens, true, requestLogOptions(logContext, requestId, null, { ...usageDetails, statusCode: proxyRes.statusCode }));
          writeGatewayLog('request_complete', responseLogFields(logContext, {
            requestId,
            model: upstreamModel || 'unknown',
            channel: channel.name,
            requestedModel,
            statusCode: proxyRes.statusCode,
            durationMs: Date.now() - startedAt,
            tokens,
            ...usageDetails,
            upstreamKeyIndex: selectedKey.index,
            upstreamKeyCount: selectedKey.count,
            upstreamKeyFingerprint: selectedKey.fingerprint,
            outputContent: truncateText(openAIData.choices?.[0]?.message?.content || ''),
            format: 'anthropic',
          }));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(openAIData));
          resolve();
        } catch (err) {
          logRequest(upstreamModel || requestedModel || 'unknown', channel.name, 0, false, requestLogOptions(logContext, requestId, err.message, { statusCode: 502 }));
          writeGatewayLog('request_complete', responseLogFields(logContext, {
            requestId,
            model: upstreamModel || 'unknown',
            channel: channel.name,
            requestedModel,
            statusCode: 502,
            durationMs: Date.now() - startedAt,
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            errorMessage: err.message,
            responseBody: truncateText(responseData),
            upstreamKeyIndex: selectedKey.index,
            upstreamKeyCount: selectedKey.count,
            upstreamKeyFingerprint: selectedKey.fingerprint,
          }));
          reject(err);
        }
      });

      proxyRes.on('error', (err) => {
        logRequest(upstreamModel || requestedModel || 'unknown', channel.name, 0, false, requestLogOptions(logContext, requestId, err.message, { statusCode: 502 }));
        writeGatewayLog('request_complete', responseLogFields(logContext, {
          requestId,
          model: upstreamModel || 'unknown',
          channel: channel.name,
          requestedModel,
          statusCode: 502,
          durationMs: Date.now() - startedAt,
          inputTokens: 0,
          outputTokens: 0,
          totalTokens: 0,
          errorMessage: err.message,
          upstreamKeyIndex: selectedKey.index,
          upstreamKeyCount: selectedKey.count,
          upstreamKeyFingerprint: selectedKey.fingerprint,
        }));
        if (!res.headersSent && hasUntriedActiveKey(channel, attemptedKeys)) {
          proxyAnthropicChatRequest(channel, req, res, data, upstreamModel, requestedModel, requestId, logContext, channelKey, attemptedKeys)
            .then(resolve, reject);
          return;
        }
        reject(err);
      });
    });

    proxy.on('error', (err) => {
      logRequest(upstreamModel || requestedModel || 'unknown', channel.name, 0, false, requestLogOptions(logContext, requestId, err.message, { statusCode: 502 }));
      writeGatewayLog('request_complete', responseLogFields(logContext, {
        requestId,
        model: upstreamModel || 'unknown',
        channel: channel.name,
        requestedModel,
        statusCode: 502,
        durationMs: Date.now() - startedAt,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        errorMessage: err.message,
        upstreamKeyIndex: selectedKey.index,
        upstreamKeyCount: selectedKey.count,
        upstreamKeyFingerprint: selectedKey.fingerprint,
      }));
      if (!res.headersSent && hasUntriedActiveKey(channel, attemptedKeys)) {
        proxyAnthropicChatRequest(channel, req, res, data, upstreamModel, requestedModel, requestId, logContext, channelKey, attemptedKeys)
          .then(resolve, reject);
        return;
      }
      reject(err);
    });

    proxy.on('timeout', () => {
      logRequest(upstreamModel || requestedModel || 'unknown', channel.name, 0, false, requestLogOptions(logContext, requestId, 'timeout', { statusCode: 504 }));
      writeGatewayLog('request_complete', responseLogFields(logContext, {
        requestId,
        model: upstreamModel || 'unknown',
        channel: channel.name,
        requestedModel,
        statusCode: 504,
        durationMs: Date.now() - startedAt,
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        errorMessage: 'timeout',
        upstreamKeyIndex: selectedKey.index,
        upstreamKeyCount: selectedKey.count,
        upstreamKeyFingerprint: selectedKey.fingerprint,
      }));
      proxy.destroy();
      if (!res.headersSent && hasUntriedActiveKey(channel, attemptedKeys)) {
        proxyAnthropicChatRequest(channel, req, res, data, upstreamModel, requestedModel, requestId, logContext, channelKey, attemptedKeys)
          .then(resolve, reject);
        return;
      }
      reject(new Error('timeout'));
    });

    proxy.write(body);
    proxy.end();
  });
}

export {
  selectChannelKey,
  proxyRequest,
  proxyAnthropicChatRequest,
};
