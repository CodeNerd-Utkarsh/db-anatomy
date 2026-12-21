// Small helpers for talking to the Hono server. Every function returns parsed JSON,
// or throws an Error whose `details` holds the server's error object.

async function request(path, options) {
  const res = await fetch(`/api${path}`, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(body.error?.message ?? `Request failed (${res.status})`), {
      details: body.error ?? {},
    });
  }
  return body;
}

export const listDatabases = () => request('/databases');

export const loadRelational = (name) => request(`/relational/${encodeURIComponent(name)}`);

export const runQuery = (name, sql) =>
  request(`/relational/${encodeURIComponent(name)}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sql, trace: true }), // the step player replays the trace
  });

export const loadDocument = (name) => request(`/document/${encodeURIComponent(name)}`);

export const runDocumentQuery = (name, query) =>
  request(`/document/${encodeURIComponent(name)}/query`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, trace: true }),
  });

export const listIndexes = (model, name) => request(`/${model}/${encodeURIComponent(name)}/indexes`);

export const loadIndexTree = (model, name, source, index) =>
  request(
    `/${model}/${encodeURIComponent(name)}/indexes/${encodeURIComponent(source)}/${encodeURIComponent(index)}`,
  );
