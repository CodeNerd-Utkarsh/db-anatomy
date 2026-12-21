// Small helpers for talking to the Hono server. Every function returns parsed JSON,
// or throws an Error whose `details` holds the server's error object.

async function request(path, options) {
  const res = await fetch(`/api${path}`, options);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Object.assign(new Error(body.error?.message ?? `Request failed (${res.status})`), {
      details: body.error ?? {},
      body, // e.g. the transaction an error aborted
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

// Your own files (FR-STO-7): browse folders on this computer, open a workbook or a JSON folder
// where it is, and close it again (the file stays).
export const browseFiles = (path) => request(`/files${path ? `?path=${encodeURIComponent(path)}` : ''}`);

export const openFile = (path) =>
  request('/opened', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ path }),
  });

export const closeFile = (model, name) =>
  request(`/opened/${model}/${encodeURIComponent(name)}`, { method: 'DELETE' });

// FR-STO-5: has the database changed on disk since `version` (saved in Excel or an editor)?
export const fileStatus = (model, name, version) =>
  request(`/${model}/${encodeURIComponent(name)}/status?version=${version}`);

// Compare mode (FR-CMP-2): the scenarios, and one run both ways.
export const listScenarios = () => request('/compare');
export const runScenario = (id) => request(`/compare/${encodeURIComponent(id)}`);

// Lessons (FR-LRN): the list, one lesson, and running a step in the sandbox.
export const listLessons = () => request('/lessons');
export const loadLesson = (id) => request(`/lessons/${encodeURIComponent(id)}`);
export const runLessonStep = (id, step, query) =>
  request(`/lessons/${encodeURIComponent(id)}/steps/${step}/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
  });

// The same two calls IndexView makes, but for a lesson's sandbox after step `step`.
export const lessonIndexApi = (id, step) => ({
  listIndexes: () => request(`/lessons/${encodeURIComponent(id)}/steps/${step}/indexes`),
  loadIndexTree: (source, index) =>
    request(
      `/lessons/${encodeURIComponent(id)}/steps/${step}/indexes/${encodeURIComponent(source)}/${encodeURIComponent(index)}`,
    ),
});

// FR-STO-2, FR-STO-6: manage the databases in data/.
const json = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});
export const createDatabase = (model, name) => request('/databases', json('POST', { model, name }));
export const renameDatabase = (model, name, to) =>
  request(`/databases/${model}/${encodeURIComponent(name)}/rename`, json('POST', { to }));
export const deleteDatabase = (model, name) =>
  request(`/databases/${model}/${encodeURIComponent(name)}`, { method: 'DELETE' });
export const resetDatabase = (name) =>
  request(`/databases/${encodeURIComponent(name)}/reset`, { method: 'POST' });
