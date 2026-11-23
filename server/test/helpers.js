import request from 'supertest';
import { io as ioClient } from 'socket.io-client';
import { createApp as buildApp } from '../src/app.js';

export const PASSWORD = 'password123';

export function createApp(opts) {
  return buildApp(opts);
}

let counter = 0;
// Unique, valid username ([a-zA-Z0-9_], 3-24 chars).
export function uniq(prefix = 'u') {
  counter += 1;
  const rand = Math.random().toString(36).slice(2, 6);
  return `${prefix}${counter}${rand}`.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 24);
}

// Registers a user through the given supertest agent (its cookie jar keeps sc_token).
// Returns the Me object from the response.
export async function register(agent, username = uniq(), { password = PASSWORD, displayName } = {}) {
  const res = await agent.post('/api/auth/register').send({
    username,
    password,
    displayName: displayName ?? username,
  });
  if (res.status !== 201) {
    throw new Error(`register(${username}) failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.user;
}

// Creates an agent + registered user. Also returns the raw JWT (for bearer / socket auth).
export async function makeUser(app, { prefix = 'u', displayName, password = PASSWORD } = {}) {
  const agent = request.agent(app);
  const username = uniq(prefix);
  const res = await agent.post('/api/auth/register').send({
    username,
    password,
    displayName: displayName ?? username,
  });
  if (res.status !== 201) {
    throw new Error(`makeUser failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  const setCookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith('sc_token='));
  const token = setCookie ? setCookie.split(';')[0].slice('sc_token='.length) : null;
  return { agent, user: res.body.user, token, password };
}

// Creates a DM between two makeUser() results (via the first user's agent). Returns the conversation.
export async function createDM(a, b) {
  const res = await a.agent.post('/api/conversations').send({ type: 'dm', userId: b.user.id });
  if (res.status !== 201 && res.status !== 200) {
    throw new Error(`createDM failed: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.conversation;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Resolves with the payload of the next `event` matching predicate; rejects after timeout.
export function waitForEvent(socket, event, { timeout = 3000, predicate = () => true } = {}) {
  return new Promise((resolve, reject) => {
    const handler = (payload) => {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`timed out waiting for socket event "${event}"`));
    }, timeout);
    socket.on(event, handler);
  });
}

// Resolves true if `event` is NOT received on socket within ms.
export function expectNoEvent(socket, event, ms = 400) {
  return new Promise((resolve, reject) => {
    const handler = (payload) => {
      clearTimeout(timer);
      socket.off(event, handler);
      reject(new Error(`unexpected "${event}" event: ${JSON.stringify(payload)}`));
    };
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve(true);
    }, ms);
    socket.on(event, handler);
  });
}

// Connects a socket.io client. Rejects if the server refuses the handshake.
export function connectSocket(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const socket = ioClient(url, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      ...opts,
    });
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error('socket connect timed out'));
    }, 5000);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      socket.close();
      reject(err);
    });
  });
}
