import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function load(path, imports) {
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, experimentalDecorators: true }
  });
  const result = {};
  new Function('require', 'exports', outputText)((name) => imports[name] ?? {}, result);
  return result;
}

const angular = {
  Injectable: () => (target) => target,
  computed: fn => fn,
  signal(initial) {
    let value = initial;
    const signal = () => value;
    signal.set = next => { value = next; };
    signal.asReadonly = () => signal;
    return signal;
  }
};

test('Clarity solo admite las rutas públicas explícitas y sin información en la URL', () => {
  const { isClarityPublicUrl } = load('../src/app/core/services/clarity.service.ts', { '@angular/core': angular });
  for (const url of ['/', '/productos', '/productos/', '/categoria/tartas', '/producto/tarta-01']) {
    assert.equal(isClarityPublicUrl(url), true, url);
  }
  for (const url of [
    '//', '/carrito', '/checkout', '/admin', '/contacto', '/login', '/registro', '/recuperar-contrasena',
    '/reset-password?token=secreto', '/favoritos', '/mis-pedidos', '/mis-notificaciones', '/legal/cookies',
    '/producto/tarta/editar', '/productos?q=correo%40example.test', '/productos#privado', '/producto/%40', '/productos;id=1'
  ]) {
    assert.equal(isClarityPublicUrl(url), false, url);
  }
});

test('la versión anterior no autoriza Clarity y las nuevas preferencias se guardan por separado', () => {
  const { CookieConsentService } = load('../src/app/core/services/cookie-consent.service.ts', { '@angular/core': angular });
  const key = 'ricosabor-cookie-consent-v1';
  const values = new Map([[key, JSON.stringify({ version: 1, necessary: true, analytics: true, marketing: true })]]);
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: {
      getItem: name => values.get(name) ?? null,
      setItem: (name, value) => values.set(name, value),
      removeItem: name => values.delete(name)
    }
  });
  try {
    const cookies = new CookieConsentService();
    assert.equal(cookies.hasDecision(), false);
    assert.equal(cookies.canUse('analytics'), false);
    cookies.save({ analytics: false, marketing: true });
    assert.equal(JSON.parse(values.get(key)).version, 2);
    assert.equal(cookies.canUse('analytics'), false);
    assert.equal(cookies.canUse('marketing'), true);
    assert.equal(new CookieConsentService().canUse('marketing'), true);
    cookies.openPreferences();
    assert.equal(cookies.configuring(), true);
    assert.equal(cookies.canUse('marketing'), true);
    cookies.save({ analytics: true, marketing: false });
    assert.equal(cookies.canUse('analytics'), true);
    assert.equal(cookies.canUse('marketing'), false);
    cookies.rejectOptional();
    assert.equal(cookies.configuring(), false);
    assert.equal(new CookieConsentService().canUse('analytics'), false);

    values.set(key, JSON.stringify({ version: 2, necessary: true, analytics: 'false', marketing: false, decidedAt: new Date().toISOString() }));
    assert.equal(new CookieConsentService().canUse('analytics'), false);
  } finally {
    delete globalThis.localStorage;
  }
});

test('F04.1 etiqueta búsquedas solo con slugs públicos reconocidos y omite el texto libre', () => {
  const productFilter = load('../src/app/core/models/product-filter.ts', {});
  const { searchClarityCommands } = load('../src/app/core/services/clarity.service.ts', {
    '@angular/core': angular, '../models/product-filter': productFilter
  });
  const results = [{ name: 'Tarta de limón', slug: 'tarta-limon' }];
  const categories = [{ label: 'Tartas', slug: 'tartas' }];
  assert.deepEqual(searchClarityCommands('Tarta de limon', results, categories), [
    ['set', 'mixsabor_search_results', '1'], ['set', 'mixsabor_search_product', 'tarta-limon'], ['event', 'mixsabor_search']
  ]);
  assert.deepEqual(searchClarityCommands('Tartas', results, categories), [
    ['set', 'mixsabor_search_results', '1'], ['set', 'mixsabor_search_category', 'tartas'], ['event', 'mixsabor_search']
  ]);
  assert.deepEqual(searchClarityCommands('synthetic@example.test', [], categories), [
    ['set', 'mixsabor_search_results', '0'], ['event', 'mixsabor_search'], ['event', 'mixsabor_search_no_results']
  ]);
  assert.deepEqual(searchClarityCommands('Tarta', results, categories), [
    ['set', 'mixsabor_search_results', '1'], ['event', 'mixsabor_search']
  ]);
  assert.deepEqual(searchClarityCommands('', results, categories), []);
});

test('F04.1 compila solo las variables públicas de Clarity y falla cerrado', async (t) => {
  const { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  const root = await mkdtemp(join(tmpdir(), 'mixsabor-env-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'scripts'));
  await mkdir(join(root, 'src', 'environments'), { recursive: true });
  const script = join(root, 'scripts', 'prepare-frontend-env.mjs');
  await copyFile(new URL('../scripts/prepare-frontend-env.mjs', import.meta.url), script);
  const generate = async (target, variables = {}) => {
    const env = { ...process.env };
    delete env.CLARITY_ENABLED;
    delete env.CLARITY_PROJECT_ID;
    execFileSync(process.execPath, [script, target], { env: { ...env, ...variables } });
    return JSON.parse(await readFile(join(root, 'src', 'environments', 'clarity.' + target + '.generated.json'), 'utf8'));
  };

  assert.deepEqual(await generate('local'), { enabled: false, projectId: '' });
  await writeFile(join(root, '.env'), 'CLARITY_ENABLED=true\nCLARITY_PROJECT_ID=publictest1\nBACKEND_SECRET=sentinel-secret\n');
  assert.deepEqual(await generate('local'), { enabled: true, projectId: 'publictest1' });
  assert.deepEqual(await generate('local', { CLARITY_ENABLED: 'false' }), { enabled: false, projectId: 'publictest1' });
  assert.deepEqual(await generate('local', { CLARITY_ENABLED: 'yes' }), { enabled: false, projectId: 'publictest1' });
  assert.deepEqual(await generate('local', { CLARITY_PROJECT_ID: '' }), { enabled: false, projectId: '' });
  assert.deepEqual(await generate('local', { CLARITY_PROJECT_ID: '<script>' }), { enabled: false, projectId: '' });
  assert.deepEqual(await generate('build', { NETLIFY: 'true' }), { enabled: false, projectId: '' });
  assert.deepEqual(await generate('build', {
    NETLIFY: 'true', CLARITY_ENABLED: 'false', CLARITY_PROJECT_ID: 'publictest1', BACKEND_SECRET: 'sentinel-secret'
  }), { enabled: false, projectId: 'publictest1' });
});
