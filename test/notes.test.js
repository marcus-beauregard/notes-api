'use strict';
// Runs against an in-memory database, so requiring the app never touches notes.db.
process.env.NOTES_DB = ':memory:';

const test = require('node:test');
const assert = require('node:assert');
const app = require('../server');

let server;
let base;

test.before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((resolve) => server.close(resolve)));

test('POST includes a Location header pointing at the created note', async () => {
  const created = await fetch(`${base}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'located', body: '' }),
  });
  assert.strictEqual(created.status, 201);
  const note = await created.json();
  assert.strictEqual(created.headers.get('location'), `/notes/${note.id}`);
});

test('DELETE removes an existing note and then reports it missing', async () => {
  const created = await fetch(`${base}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'first', body: 'hello' }),
  });
  assert.strictEqual(created.status, 201);
  const note = await created.json();

  const deleted = await fetch(`${base}/notes/${note.id}`, { method: 'DELETE' });
  assert.strictEqual(deleted.status, 204);

  const gone = await fetch(`${base}/notes/${note.id}`);
  assert.strictEqual(gone.status, 404);
});

test('DELETE of a missing note returns 404 instead of a second 204', async () => {
  const missing = await fetch(`${base}/notes/999999`, { method: 'DELETE' });
  assert.strictEqual(missing.status, 404);
  assert.deepStrictEqual(await missing.json(), { error: 'not found' });
});

test('DELETE of a non-numeric id returns 404, not a driver error', async () => {
  const bad = await fetch(`${base}/notes/nope`, { method: 'DELETE' });
  assert.strictEqual(bad.status, 404);
  assert.deepStrictEqual(await bad.json(), { error: 'not found' });
});

test('POST rejects a non-string title with 400 instead of a driver 500', async () => {
  const bad = await fetch(`${base}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 42 }),
  });
  assert.strictEqual(bad.status, 400);
  assert.deepStrictEqual(await bad.json(), { error: 'title must be a string' });
});

test('POST rejects a non-string body with 400 instead of a driver 500', async () => {
  const bad = await fetch(`${base}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'valid', body: [] }),
  });
  assert.strictEqual(bad.status, 400);
  assert.deepStrictEqual(await bad.json(), { error: 'body must be a string' });
});

async function createNote(title, body) {
  const payload = body === undefined ? { title } : { title, body };
  const res = await fetch(`${base}/notes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  assert.strictEqual(res.status, 201);
  return res.json();
}

test('POST creates a note with default empty body and returns persisted fields', async () => {
  const minimal = await createNote('no-body-note');
  assert.strictEqual(typeof minimal.id, 'number');
  assert.strictEqual(minimal.title, 'no-body-note');
  assert.strictEqual(minimal.body, '');
  assert.strictEqual(typeof minimal.created_at, 'string');

  const full = await createNote('with-body', 'hello world');
  assert.strictEqual(full.title, 'with-body');
  assert.strictEqual(full.body, 'hello world');
});

test('POST rejects missing or empty title with 400', async () => {
  for (const payload of [{}, { body: 'orphan body' }, { title: '' }]) {
    const res = await fetch(`${base}/notes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.strictEqual(res.status, 400);
    assert.deepStrictEqual(await res.json(), { error: 'title is required' });
  }
});

test('GET /notes/:id fetches an existing note and returns 404 when missing', async () => {
  const created = await createNote('fetch-one', 'note content');
  const found = await fetch(`${base}/notes/${created.id}`);
  assert.strictEqual(found.status, 200);
  assert.deepStrictEqual(await found.json(), created);

  const missing = await fetch(`${base}/notes/999999`);
  assert.strictEqual(missing.status, 404);
  assert.deepStrictEqual(await missing.json(), { error: 'not found' });
});

test('GET /notes returns list and supports page and size pagination', async () => {
  const createdIds = [];
  for (const label of ['page-a', 'page-b', 'page-c']) {
    const note = await createNote(label, `body-${label}`);
    createdIds.push(note.id);
  }

  const allRes = await fetch(`${base}/notes`);
  assert.strictEqual(allRes.status, 200);
  const allNotes = await allRes.json();
  assert.ok(Array.isArray(allNotes));
  assert.ok(allNotes.length >= 3);
  for (const id of createdIds) {
    assert.ok(allNotes.some((n) => n.id === id));
  }

  const page1Res = await fetch(`${base}/notes?page=1&size=2`);
  assert.strictEqual(page1Res.status, 200);
  const page1 = await page1Res.json();
  assert.strictEqual(page1.length, 2);

  const page2Res = await fetch(`${base}/notes?page=2&size=2`);
  assert.strictEqual(page2Res.status, 200);
  const page2 = await page2Res.json();
  assert.ok(page2.length >= 1 && page2.length <= 2);

  const page1Ids = new Set(page1.map((n) => n.id));
  for (const note of page2) {
    assert.strictEqual(page1Ids.has(note.id), false);
  }

  const beyondRes = await fetch(`${base}/notes?page=999&size=20`);
  assert.strictEqual(beyondRes.status, 200);
  assert.deepStrictEqual(await beyondRes.json(), []);
});

test('PATCH updates title and body independently and persists changes', async () => {
  const created = await createNote('original-title', 'original-body');

  const patchTitle = await fetch(`${base}/notes/${created.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'updated-title' }),
  });
  assert.strictEqual(patchTitle.status, 200);
  const afterTitle = await patchTitle.json();
  assert.strictEqual(afterTitle.title, 'updated-title');
  assert.strictEqual(afterTitle.body, 'original-body');

  const patchBody = await fetch(`${base}/notes/${created.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ body: 'updated-body' }),
  });
  assert.strictEqual(patchBody.status, 200);
  const afterBody = await patchBody.json();
  assert.strictEqual(afterBody.title, 'updated-title');
  assert.strictEqual(afterBody.body, 'updated-body');

  const fetched = await fetch(`${base}/notes/${created.id}`);
  assert.strictEqual(fetched.status, 200);
  assert.deepStrictEqual(await fetched.json(), afterBody);
});

test('PATCH rejects an empty body with 400', async () => {
  const created = await createNote('empty-patch', 'stay');
  const res = await fetch(`${base}/notes/${created.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.strictEqual(res.status, 400);
  assert.deepStrictEqual(await res.json(), { error: 'title or body is required' });
});

test('PATCH rejects bad title and body types with 400', async () => {
  const created = await createNote('type-patch', 'ok');

  for (const title of [123, '   ']) {
    const res = await fetch(`${base}/notes/${created.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    assert.strictEqual(res.status, 400);
    assert.deepStrictEqual(await res.json(), { error: 'title must be a non-empty string' });
  }

  const badBody = await fetch(`${base}/notes/${created.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ body: 42 }),
  });
  assert.strictEqual(badBody.status, 400);
  assert.deepStrictEqual(await badBody.json(), { error: 'body must be a string' });
});

test('PATCH of a missing note returns 404', async () => {
  const res = await fetch(`${base}/notes/999999`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'ghost' }),
  });
  assert.strictEqual(res.status, 404);
  assert.deepStrictEqual(await res.json(), { error: 'not found' });
});
