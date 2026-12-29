import { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

export type ToolCallOpenApiOperation = {
  name: string;
  path: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'PATCH';
  input: Record<string, any>;
  pathParamKeys?: Array<string>;
  queryParamKeys?: Array<string>;
};

export type ToolCallOpenApiRequestConfig = {
  url: string;
  headers: Record<string, string>;
  body?: string | null | undefined;
  method: ToolCallOpenApiOperation['method'];
};

export type ExecuteToolCallOpenApiOperationCbPayload = ToolCallOpenApiRequestConfig & {
  operation: ToolCallOpenApiOperation;
};

export type ExecuteToolCallOpenApiOperationCb = (
  payload: ExecuteToolCallOpenApiOperationCbPayload,
) => Promise<any>;

function toQueryParams(obj: Record<string, any>): string {
  const params = new URLSearchParams();

  for (const key in obj) {
    const value = obj[key];

    if (value == null) {
      continue;
    }

    if (Array.isArray(value)) {
      value.forEach((v) => params.append(key, String(v)));
    } else if (typeof value === 'object') {
      params.append(key, JSON.stringify(value));
    } else {
      params.append(key, String(value));
    }
  }

  const str = params.toString();

  if (str === '') {
    return '';
  }

  return `?${str}`;
}

export const prepareToolCallOperation = (
  operation: ToolCallOpenApiOperation,
): ExecuteToolCallOpenApiOperationCbPayload => {
  const queryParamKeys = new Set(operation.queryParamKeys ?? []);
  const pathParamKeys = new Set(operation.pathParamKeys ?? []);
  const method = operation.method.toUpperCase();
  const allowsBody = method !== 'GET' && method !== 'HEAD';

  const queryParams: Record<string, string> = {};
  const pathParams: Record<string, string> = {};
  const body: Record<string, any> = {};
  const headers: HeadersInit = {};

  for (const [key, value] of Object.entries(operation.input)) {
    if (queryParamKeys.has(key)) {
      queryParams[key] = value;
    } else if (pathParamKeys.has(key)) {
      pathParams[key] = value;
    } else if (allowsBody && value !== undefined) {
      // Never attach a body on GET/HEAD (fetch throws), and omit undefined keys so
      // omitted optional properties never produce "{}". Explicit null stays in POST/PATCH bodies.
      body[key] = value;
    }
  }

  let resolvedPath = operation.path;

  for (const paramKey of pathParamKeys) {
    const value = encodeURIComponent(pathParams[paramKey] ?? '');
    // An empty path parameter drops its segment from the URL (for example `/projects/p1/tasks/`
    // or `/projects//tasks/t1`), so the request can hit a different path than the operation's.
    if (value === '') {
      throw new Error(`Path parameter "${paramKey}" cannot be empty`);
    }
    // encodeURIComponent leaves "." and ".." as they are, and a URL parser resolves them as
    // dot segments, so the request would go to a different path than the operation's.
    if (value === '.' || value === '..') {
      throw new Error(`Path parameter "${paramKey}" cannot be "${value}"`);
    }
    resolvedPath = resolvedPath.replace(`{${paramKey}}`, value);
  }

  if (Object.keys(body).length > 0) {
    headers['Accept'] = 'application/json';
    headers['Content-Type'] = 'application/json';
  }

  const url = `${resolvedPath}${toQueryParams(queryParams)}`;

  return {
    url,
    headers,
    body: Object.keys(body).length > 0 ? JSON.stringify(body) : undefined,
    method: operation.method,
    operation,
  };
};

export type OpenAPIToolRuntimeConfigOpts = {
  // basic configuration
  url?: string;
  fetch?: (...args: any[]) => Promise<any>;
  headers?: Record<string, string>;

  // other names for `url` and `fetch`; `fetchFn` is called as fetchFn(url, init)
  baseUrl?: string;
  fetchFn?: (...args: any[]) => Promise<any>;

  // custom implementation of the tool call
  executeToolCall?: ExecuteToolCallOpenApiOperationCb;
  normalizeResponse?: Record<string, (response: any) => CallToolResult>;
  // per operation: change the response data, which is then returned as JSON text
  responseNormalizers?: Record<string, (data: any) => unknown>;
};

// A handler configured for this operation; inherited Object members such as `toString` are not handlers.
const ownHandler = <T>(handlers: Record<string, T> | undefined, name: string): T | undefined =>
  handlers && Object.prototype.hasOwnProperty.call(handlers, name) ? handlers[name] : undefined;

export class OpenAPIToolRuntimeConfig {
  config: OpenAPIToolRuntimeConfigOpts;

  constructor(config: OpenAPIToolRuntimeConfigOpts) {
    if (config.url !== undefined && config.baseUrl !== undefined && config.url !== config.baseUrl) {
      throw new Error(
        'OpenAPIToolRuntimeConfig: "url" and "baseUrl" are set to different values. Set one of them.',
      );
    }
    if (
      config.fetch !== undefined &&
      config.fetchFn !== undefined &&
      config.fetch !== config.fetchFn
    ) {
      throw new Error(
        'OpenAPIToolRuntimeConfig: "fetch" and "fetchFn" are set to different functions. Set one of them.',
      );
    }
    for (const name of Object.keys(config.responseNormalizers ?? {})) {
      if (ownHandler(config.normalizeResponse, name)) {
        throw new Error(
          `OpenAPIToolRuntimeConfig: operation "${name}" is in both "normalizeResponse" and "responseNormalizers". Set one of them.`,
        );
      }
    }
    this.config = config;
  }

  private async defaultExecuteToolCall(payload: ExecuteToolCallOpenApiOperationCbPayload) {
    const response = await this.fetch(`${this.baseUrl}${payload.url}`, {
      method: payload.method,
      body: payload.body,
      headers: {
        ...payload.headers,
        ...this.config.headers,
      },
    });

    if (!response.ok) {
      // Surface API errors instead of handing the error body back as a successful
      // tool result. Read the body as text (works for JSON or non-JSON errors) and
      // throw — executeToolCall turns this into an `isError` CallToolResult so the
      // model sees a real failure rather than a 401/422/500 payload that looks like success.
      const body = await response.text().catch(() => '');
      throw new Error(
        `Taskade API request failed: ${response.status} ${response.statusText}${body ? ` — ${body}` : ''}`,
      );
    }

    // A success response can have no body, for example a 204 No Content after a DELETE.
    // `response.json()` throws on an empty body, so read the text, and give `null` when it
    // is empty.
    const text = await response.text();
    return text.trim() === '' ? null : JSON.parse(text);
  }

  async executeToolCall(operation: ToolCallOpenApiOperation): Promise<CallToolResult> {
    try {
      const payload = prepareToolCallOperation(operation);
      const response = await (this.config.executeToolCall?.(payload) ??
        this.defaultExecuteToolCall(payload));
      return await this.normaliseResponse(operation, response);
    } catch (error) {
      // Return a proper error result (instead of rethrowing) so the model gets a
      // clear, actionable failure message. Covers HTTP errors (thrown above) and
      // network/transport failures alike.
      console.error('OPENAPI_TOOL_CALL_ERROR', error);
      return {
        isError: true,
        content: [
          {
            type: 'text',
            text: `Tool "${operation.name}" failed: ${
              error instanceof Error ? error.message : String(error)
            }`,
          },
        ],
      };
    }
  }

  private async normaliseResponse(
    operation: ToolCallOpenApiOperation,
    response: any,
  ): Promise<CallToolResult> {
    const normaliser = ownHandler(this.config.normalizeResponse, operation.name);

    if (normaliser) {
      return normaliser(response);
    }

    const dataNormaliser = ownHandler(this.config.responseNormalizers, operation.name);

    if (dataNormaliser) {
      const data = await dataNormaliser(response);
      return {
        content: [{ type: 'text', text: JSON.stringify(data === undefined ? null : data) }],
      };
    }

    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify(response),
        },
      ],
    };
  }

  get baseUrl() {
    const url = this.config.url ?? this.config.baseUrl;
    if (url) {
      return url;
    }

    throw new Error('"url" (or "baseUrl") is not defined');
  }

  get fetch() {
    const fetch = this.config.fetch ?? this.config.fetchFn ?? globalThis.fetch;

    if (!fetch) {
      throw new Error('fetch is not defined');
    }

    return fetch.bind(fetch);
  }
}
