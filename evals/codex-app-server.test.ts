/** The app-server conversation is exercised with hand-written protocol messages, without a host. */
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { CodexAppSession } from './codex-app-server.js';

it('starts one isolated ephemeral thread and turn, retaining all notifications', () => {
  const session = new CodexAppSession({
    cwd: '/trial/project',
    model: 'model',
    prompt: 'prompt',
    version: '1',
    apiKey: 'test-key',
    home: '/trial/host-home',
  });
  expect(session.start()).toEqual({
    id: 1,
    method: 'initialize',
    params: {
      clientInfo: { name: 'normalizer-evals', title: null, version: '1' },
      capabilities: { experimentalApi: true },
    },
  });
  expect(
    session.receive({ id: 1, result: { userAgent: 'codex', codexHome: '/trial/host-home' } }),
  ).toEqual([
    { method: 'initialized' },
    { id: 2, method: 'account/login/start', params: { type: 'apiKey', apiKey: 'test-key' } },
  ]);
  expect(session.receive({ id: 2, result: { type: 'apiKey' } })).toEqual([
    {
      id: 3,
      method: 'thread/start',
      params: {
        cwd: '/trial/project',
        model: 'model',
        ephemeral: true,
        approvalPolicy: 'never',
        permissions: 'eval-trial',
        experimentalRawEvents: true,
        config: { bypass_hook_trust: true },
      },
    },
  ]);
  expect(
    session.receive({
      id: 3,
      result: {
        thread: { id: 'thread' },
        model: 'model',
        cwd: '/trial/project',
        approvalPolicy: 'never',
        activePermissionProfile: { id: 'eval-trial' },
      },
    }),
  ).toEqual([
    {
      id: 4,
      method: 'turn/start',
      params: { threadId: 'thread', input: [{ type: 'text', text: 'prompt', text_elements: [] }] },
    },
  ]);
  expect(
    session.receive({ id: 4, result: { turn: { id: 'turn', status: 'inProgress' } } }),
  ).toEqual([]);
  const hook = {
    method: 'hook/completed',
    params: { threadId: 'thread', turnId: 'turn', run: {} },
  };
  expect(session.receive(hook)).toEqual([]);
  expect(
    session.receive({
      method: 'turn/completed',
      params: { threadId: 'thread', turn: { id: 'turn', status: 'completed', error: null } },
    }),
  ).toEqual([]);
  expect(session.done).toBe(true);
  expect(session.notifications).toEqual([
    hook,
    {
      method: 'turn/completed',
      params: { threadId: 'thread', turn: { id: 'turn', status: 'completed', error: null } },
    },
  ]);
});

it('rejects errors, out-of-order replies, unrelated turns and server requests', () => {
  const make = () =>
    new CodexAppSession({
      cwd: '/trial',
      model: 'm',
      prompt: 'p',
      version: '1',
      apiKey: 'test-key',
      home: '/trial/home',
    });
  const first = make();
  first.start();
  expect(() => first.receive({ id: 1, error: { code: -1, message: 'error' } })).toThrow();
  const second = make();
  second.start();
  expect(() => second.receive({ id: 2, result: {} })).toThrow();
  const third = make();
  third.start();
  expect(() => third.receive({ id: 4, method: 'approval', params: {} })).toThrow();
});

it('exchanges JSONL with a subprocess and captures complete notifications without a model', async () => {
  const { executeCodexApp } = await import('./codex-app-transport.js');
  const script = `
const readline = require('node:readline');
readline.createInterface({input:process.stdin}).on('line', (line) => {
 const m = JSON.parse(line);
 if (m.id === 1) console.log(JSON.stringify({id:1,result:{userAgent:'test',codexHome:'/trial/home'}}));
 if (m.id === 2) console.log(JSON.stringify({id:2,result:{type:'apiKey'}}));
 if (m.id === 3) console.log(JSON.stringify({id:3,result:{thread:{id:'t'},model:'m',cwd:'/trial',approvalPolicy:'never',activePermissionProfile:{id:'eval-trial'}}}));
 if (m.id === 4) {
 console.log(JSON.stringify({id:4,result:{turn:{id:'u',status:'inProgress'}}}));
 console.log(JSON.stringify({method:'hook/completed',params:{threadId:'t',turnId:'u',run:{id:'example'}}}));
 console.log(JSON.stringify({method:'turn/completed',params:{threadId:'t',turn:{id:'u',status:'completed',error:null}}}));
 }
});`;
  const result = await executeCodexApp(
    process.execPath,
    ['-e', script],
    { cwd: process.cwd(), env: {}, timeoutMs: 5000 },
    {
      cwd: '/trial',
      home: '/trial/home',
      model: 'm',
      prompt: 'p',
      version: '1',
      apiKey: 'test-key',
    },
  );
  expect(result.exitCode).toBe(0);
  expect(result.session.identity).toEqual({ threadId: 't', turnId: 'u', modelId: 'm' });
  expect(result.session.notifications).toHaveLength(2);
  expect(result.stdout).toContain('hook/completed');
});

it('handles a completed turn notification arriving before its start reply', () => {
  const session = new CodexAppSession({
    cwd: '/trial',
    home: '/trial/home',
    model: 'm',
    prompt: 'p',
    version: '1',
    apiKey: 'test-key',
  });
  session.start();
  session.receive({ id: 1, result: { userAgent: 'test', codexHome: '/trial/home' } });
  session.receive({ id: 2, result: { type: 'apiKey' } });
  session.receive({
    id: 3,
    result: {
      thread: { id: 't' },
      model: 'm',
      cwd: '/trial',
      approvalPolicy: 'never',
      activePermissionProfile: { id: 'eval-trial' },
    },
  });
  session.receive({
    method: 'turn/completed',
    params: { threadId: 't', turn: { id: 'u', status: 'completed', error: null } },
  });
  session.receive({ id: 4, result: { turn: { id: 'u', status: 'inProgress' } } });
  expect(session.done).toBe(true);
});

it('refuses an unexpected home or permission profile before submitting a turn', () => {
  const options = {
    cwd: '/trial',
    home: '/trial/home',
    model: 'm',
    prompt: 'p',
    version: '1',
    apiKey: 'test-key',
  };
  const wrongHome = new CodexAppSession(options);
  wrongHome.start();
  expect(() =>
    wrongHome.receive({ id: 1, result: { userAgent: 'test', codexHome: '/other' } }),
  ).toThrow();
  const wrongProfile = new CodexAppSession(options);
  wrongProfile.start();
  wrongProfile.receive({ id: 1, result: { userAgent: 'test', codexHome: '/trial/home' } });
  wrongProfile.receive({ id: 2, result: { type: 'apiKey' } });
  expect(() =>
    wrongProfile.receive({
      id: 3,
      result: {
        thread: { id: 't' },
        model: 'm',
        cwd: '/trial',
        approvalPolicy: 'never',
        activePermissionProfile: { id: ':workspace' },
      },
    }),
  ).toThrow();
});

it('marks truncated and timed-out subprocess exchanges unsuccessful', async () => {
  const { executeCodexApp } = await import('./codex-app-transport.js');
  const session = {
    cwd: '/trial',
    home: '/trial/home',
    model: 'm',
    prompt: 'p',
    version: '1',
    apiKey: 'test-key',
  };
  const options = { cwd: process.cwd(), env: {}, timeoutMs: 5000 };
  const truncated = await executeCodexApp(
    process.execPath,
    ['-e', "process.stdout.write('{')"],
    options,
    session,
  );
  expect(truncated.protocolError).toBeTruthy();
  expect(truncated.session.done).toBe(false);
  const timed = await executeCodexApp(
    process.execPath,
    ['-e', 'setInterval(() => {}, 1000)'],
    { ...options, timeoutMs: 50 },
    session,
  );
  expect(timed.timedOut).toBe(true);
  expect(timed.session.done).toBe(false);
});

it.each(['success', 'truncated'] as const)('terminates descendants after %s EOF', async (mode) => {
  if (process.platform === 'win32') return;
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { executeCodexApp } = await import('./codex-app-transport.js');
  const root = await mkdtemp(join(tmpdir(), 'eval-child-'));
  const marker = join(root, 'survived');
  const childScript = `process.send('ready');setTimeout(() => require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'alive'), 500)`;
  const createChild = `const c=require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(childScript)}],{stdio:['ignore','ignore','ignore','ipc']});console.error(c.pid);c.once('message',()=>{c.disconnect();c.unref();finish();});`;
  const script =
    mode === 'truncated'
      ? `process.stdin.once('data',()=>{const finish=()=>process.stdout.write('{',()=>process.exit(0));${createChild}});`
      : `const r=require('node:readline').createInterface({input:process.stdin});r.on('line',l=>{const m=JSON.parse(l);const emit=x=>console.log(JSON.stringify(x));if(m.id===1)emit({id:1,result:{userAgent:'test',codexHome:'/trial/home'}});if(m.id===2)emit({id:2,result:{type:'apiKey'}});if(m.id===3)emit({id:3,result:{thread:{id:'t'},model:'m',cwd:'/trial',approvalPolicy:'never',activePermissionProfile:{id:'eval-trial'}}});if(m.id===4){const finish=()=>{emit({id:4,result:{turn:{id:'u',status:'inProgress'}}});emit({method:'turn/completed',params:{threadId:'t',turn:{id:'u',status:'completed',error:null}}});};${createChild}}});r.on('close',()=>process.exit(0));`;
  let pid = 0;
  try {
    const result = await executeCodexApp(
      process.execPath,
      ['-e', script],
      { cwd: root, env: {}, timeoutMs: 5000 },
      {
        cwd: '/trial',
        home: '/trial/home',
        model: 'm',
        prompt: 'p',
        version: '1',
        apiKey: 'test-key',
      },
    );
    pid = Number(result.stderr.trim());
    expect(pid).toBeGreaterThan(0);
    expect(result.protocolError).toBe(
      mode === 'truncated' ? 'Truncated app-server message' : undefined,
    );
    await new Promise((resolve) => setTimeout(resolve, 800));
    await expect(readFile(marker, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    if (pid)
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* Already terminated. */
      }
    await rm(root, { recursive: true, force: true });
  }
});
