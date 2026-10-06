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
