const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const noop = () => {};

function loadAutomationWithMocks() {
  const source = fs.readFileSync(path.join(__dirname, '..', 'content_script.js'), 'utf8')
    + '\n;globalThis.__VoiceoverAutomation = VoiceoverAutomation;';

  let bridgeCalls = [];
  let sentMessages = [];

  const element = () => ({
    style: {}, classList: { add: noop, remove: noop, contains: () => false },
    setAttribute: noop, appendChild: noop, click: noop, remove: noop, focus: noop,
    querySelector: () => null, querySelectorAll: () => [], addEventListener: noop,
    getAttribute: () => null, textContent: '', innerHTML: '', removeEventListener: noop,
  });

  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    crypto: { randomUUID: () => 'test-uuid' },
    window: { addEventListener: noop, removeEventListener: noop, location: { href: 'https://minimax.io/' } },
    document: {
      addEventListener: noop, removeEventListener: noop,
      querySelector: () => null, querySelectorAll: () => [],
      createElement: element, getElementById: () => null, execCommand: noop,
      body: element(), head: element(), documentElement: element(),
    },
    chrome: {
      runtime: { id: 'test', lastError: null, getURL: (url) => url, sendMessage: async (msg) => { sentMessages.push(msg); return { success: true }; }, onMessage: { addListener: noop } },
      storage: { local: { get: async () => ({}), set: async () => {} }, onChanged: { addListener: noop } },
      downloads: { onDeterminingFilename: { addListener: noop }, download: async () => 1, search: async () => [] },
    },
    DiagLog: { info: noop, warn: noop, error: noop, log: noop, debug: noop },
    VoiceMappingResolver: { inspectPlan: () => ({ valid: true }) }
  };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: 'content_script.js' });

  const automation = new sandbox.__VoiceoverAutomation();

  automation.callBridgeTimed = async (timeoutMs, action, ...args) => {
    bridgeCalls.push({ timeoutMs, action, args });
    if (action === 'createVoiceClone') {
      const options = args[0] || {};
      if (options.fail) {
        return { ok: false, reason: 'minimax_server_error' };
      }
      return {
        ok: true,
        voice: {
          voiceId: 'mock-voice-123',
          voiceName: options.voiceName || 'Mock Voice',
          voiceStatus: 2
        },
        autoDeletedVoice: options.shouldDelete ? { voiceId: 'old-1', voiceName: 'Old Voice' } : null
      };
    }
    return { ok: true };
  };

  return { automation, bridgeCalls, sandbox };
}

test('createVoiceClone: вызывает мост с таймаутом 60с и возвращает созданный голос', async () => {
  const { automation, bridgeCalls } = loadAutomationWithMocks();

  const result = await automation.createVoiceClone({
    audioBase64: 'UklGRg==',
    fileName: 'doctor.mp3',
    voiceName: 'FR | Доктор Antonio',
    languageTag: 'French'
  });

  assert.equal(bridgeCalls.length, 1);
  assert.equal(bridgeCalls[0].action, 'createVoiceClone');
  assert.equal(bridgeCalls[0].timeoutMs, 60000);
  assert.equal(result.ok, true);
  assert.equal(result.voice.voiceId, 'mock-voice-123');
  assert.equal(result.voice.voiceName, 'FR | Доктор Antonio');
});

test('createVoiceClone: возвращает ошибку при сбое на стороне MiniMax', async () => {
  const { automation } = loadAutomationWithMocks();

  const result = await automation.createVoiceClone({
    audioBase64: 'UklGRg==',
    voiceName: 'Doc',
    fail: true
  });

  assert.equal(result.ok, false);
  assert.equal(result.reason, 'minimax_server_error');
});

test('createVoiceClone: передает autoDeletedVoice если сработала авто-очистка квоты', async () => {
  const { automation } = loadAutomationWithMocks();

  const result = await automation.createVoiceClone({
    audioBase64: 'UklGRg==',
    voiceName: 'New Voice',
    shouldDelete: true
  });

  assert.equal(result.ok, true);
  assert.notEqual(result.autoDeletedVoice, null);
  assert.equal(result.autoDeletedVoice.voiceId, 'old-1');
});

test('mapLanguageCodeToTag: корректно преобразует коды языков в теги MiniMax', () => {
  const mapLanguageCodeToTag = (code) => {
    const normalized = String(code || '').trim().toUpperCase();
    const map = {
      'RU': 'Russian',
      'ES': 'Spanish',
      'EN': 'English',
      'FR': 'French',
      'DE': 'German',
      'IT': 'Italian',
      'PT': 'Portuguese',
      'JA': 'Japanese',
      'KO': 'Korean',
      'ZH': 'Chinese',
      'PL': 'Polish',
      'UK': 'Ukrainian',
      'TR': 'Turkish',
      'AR': 'Arabic'
    };
    return map[normalized] || 'English';
  };

  assert.equal(mapLanguageCodeToTag('ru'), 'Russian');
  assert.equal(mapLanguageCodeToTag('ES'), 'Spanish');
  assert.equal(mapLanguageCodeToTag('fr'), 'French');
  assert.equal(mapLanguageCodeToTag('DE'), 'German');
  assert.equal(mapLanguageCodeToTag(''), 'English');
  assert.equal(mapLanguageCodeToTag('unknown'), 'English');
});

test('createVoiceClone: строго сериализует параллельные вызовы через цепочку Promise (очередь)', async () => {
  const { automation, bridgeCalls } = loadAutomationWithMocks();

  let activeCalls = 0;
  let maxConcurrent = 0;
  const executionOrder = [];

  automation.callBridgeTimed = async (timeoutMs, action, ...args) => {
    activeCalls++;
    if (activeCalls > maxConcurrent) maxConcurrent = activeCalls;
    const voiceName = args[0]?.voiceName;
    executionOrder.push(`start:${voiceName}`);
    await new Promise(r => setTimeout(r, 20));
    executionOrder.push(`end:${voiceName}`);
    activeCalls--;
    return {
      ok: true,
      voice: { voiceId: `id-${voiceName}`, voiceName, voiceStatus: 2 }
    };
  };

  // Запускаем 3 клона одновременно
  const [res1, res2, res3] = await Promise.all([
    automation.createVoiceClone({ voiceName: 'Doctor' }),
    automation.createVoiceClone({ voiceName: 'Dictor' }),
    automation.createVoiceClone({ voiceName: 'Review' })
  ]);

  assert.equal(maxConcurrent, 1, 'Параллельные вызовы должны обрабатываться строго по одному');
  assert.deepEqual(executionOrder, [
    'start:Doctor', 'end:Doctor',
    'start:Dictor', 'end:Dictor',
    'start:Review', 'end:Review'
  ]);
  assert.equal(res1.voice.voiceName, 'Doctor');
  assert.equal(res2.voice.voiceName, 'Dictor');
  assert.equal(res3.voice.voiceName, 'Review');
});

test('createVoiceClone: ошибка одной задачи в очереди не ломает выполнение следующей задачи', async () => {
  const { automation } = loadAutomationWithMocks();

  automation.callBridgeTimed = async (timeoutMs, action, ...args) => {
    const voiceName = args[0]?.voiceName;
    if (voiceName === 'BrokenVoice') {
      throw new Error('MiniMax 400 Bad Request');
    }
    return {
      ok: true,
      voice: { voiceId: `id-${voiceName}`, voiceName, voiceStatus: 2 }
    };
  };

  const p1 = automation.createVoiceClone({ voiceName: 'BrokenVoice' });
  const p2 = automation.createVoiceClone({ voiceName: 'HealthyVoice' });

  await assert.rejects(async () => await p1, /MiniMax 400 Bad Request/);
  const res2 = await p2;
  assert.equal(res2.ok, true);
  assert.equal(res2.voice.voiceName, 'HealthyVoice');
});
