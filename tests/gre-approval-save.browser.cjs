'use strict';
// Actual Chrome, production PWA build and isolated SUNAT/Billing/Identity entrypoints.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const {createRequire} = require('node:module');
const {spawn, spawnSync} = require('node:child_process');
const {main} = require('./native-gre-bootstrap.e2e.cjs');

const root = path.resolve(__dirname, '..');
const app = path.join(root, 'apps/web-pwa');
const output = path.join(root, 'output/gre-habilitacion-review');
const uri = '/api/v1/setup/sunat/1/PRODUCTION/guides/administration';
const playwright = process.env.FACTUEZ_PLAYWRIGHT_PACKAGE_JSON;
assert.deepEqual(process.argv.slice(2), ['--isolated-synthetic-only']);
assert(playwright && path.isAbsolute(playwright), 'Set FACTUEZ_PLAYWRIGHT_PACKAGE_JSON to an installed Playwright package manifest');
const {chromium, expect: defaultExpect} = createRequire(playwright)('@playwright/test');
const expect = defaultExpect.configure({timeout: 20000});
const results = {api: [], chrome: []};

async function startPwa() {
  for (const directory of [root, app]) {
    for (const file of ['.env', '.env.local', '.env.production', '.env.production.local']) {
      assert(!fs.existsSync(path.join(directory, file)), 'Unexpected application environment file');
    }
  }
  const probe = net.createServer();
  await new Promise((resolve, reject) => probe.listen(0, '127.0.0.1', resolve).once('error', reject));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const origin = 'http://127.0.0.1:' + port;
  const env = {NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1'};
  for (const key of ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const log = fs.openSync(path.join(output, 'pwa.log'), 'w');
  const next = createRequire(path.join(app, 'package.json')).resolve('next/dist/bin/next');
  const server = spawn(process.execPath, [next, 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
    cwd: app, env, windowsHide: true, stdio: ['ignore', log, log],
  });
  fs.closeSync(log);
  const stop = () => {
    if (server.exitCode !== null) return;
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], {windowsHide: true});
    else server.kill();
  };
  try {
    await expect.poll(async () => (await fetch(origin + '/login').catch(() => null))?.ok).toBe(true);
    return {origin, stop};
  } catch (error) {
    stop();
    throw error;
  }
}

const work = async ({http, id, ruc, result}) => {
  const read = async () => {
    const response = await http('sunat', uri);
    assert.equal(response.status, 200);
    return response.json();
  };
  const write = async (doc, draft) => {
    const response = await http('sunat', uri, 'PUT', {expectedRevision: doc.revision, draft, reviewGoods: false});
    return {status: response.status, body: await response.json()};
  };
  const first = await read();
  const date = new Date(Date.now() + 90 * 86400000).toISOString().slice(0, 10);
  const supplier = {ruc: '20000000028', legalName: 'PROVEEDOR SINTÉTICO'};
  const vehicle = {id: id(601), active: true, plate: 'TST042', registration: 'REG0000042'};
  const route = {id: id(602), active: true, name: 'RECORRIDO SINTÉTICO A',
    origin: {ubigeo: '150101', address: 'Almacén sintético de partida', establishmentCode: '0001'},
    destination: {ubigeo: '150101', address: 'Almacén sintético de llegada', establishmentCode: '0001'}, supplier};
  const special = {...route, id: id(603), name: 'RECORRIDO SINTÉTICO B', origin: {...route.origin, ubigeo: '050502'}};
  const value = {branchId: id(2), profile: 'GRE09_HYDROCARBON_PRIVATE02_V1', family: 'DIESEL', supplier,
    routeUbigeos: [route.origin.ubigeo, route.destination.ubigeo], geography: 'OUTSIDE_SPECIAL_ZONE',
    documentRegime: 'ORDINARY_GRE', senderRegistration: 'RH-REMITENTE-QA', vehiclePlate: vehicle.plate,
    vehicleAuthorization: 'RH-VEHICULO-QA', carrierRuc: null, carrierLegalName: null, carrierRegistration: null,
    mtcRegistration: null, scopRequired: true, reviewMethod: 'OPERATOR_ATTESTED_V1', validUntil: date + 'T23:59:59-05:00'};
  const approval = {id: id(604), active: true, reviewId: id(605), routeId: route.id, vehicleId: vehicle.id,
    operatorReviewConfirmed: true, value};
  const prepared = await write(first, {...first.draft, routes: [route, special], vehicles: [vehicle], approvals: [approval]});
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  assert.equal(prepared.body.draft.approvals.length, 1);
  assert.equal(prepared.body.operatorReviews[0].reviewId, approval.reviewId);
  for (const scenario of [
    {name: 'diesel-declared-special', patch: {geography: 'SPECIAL_ZONE'}},
    {name: 'gasohol-declared-special', patch: {geography: 'SPECIAL_ZONE', family: 'GASOHOL_REGULAR'}},
    {name: 'outside-explicit-intermediate', patch: {routeUbigeos: ['150101', '050502', '150101']}},
    {name: 'outside-special-control-intermediate', patch: {routeUbigeos: ['150101', '170101', '150101']}},
  ]) {
    const response = await write(prepared.body, {...prepared.body.draft,
      approvals: [{...approval, reviewId: id(606), value: {...value, ...scenario.patch}}]});
    assert.equal(response.status, 400, scenario.name);
    assert.equal(response.body.code, 'GRE_APPROVAL_SPECIAL_GEOGRAPHY');
    assert.equal((await read()).revision, prepared.body.revision);
    results.api.push({scenario: scenario.name, ...response});
  }

  const {origin, stop} = await startPwa();
  let browser;
  try {
    browser = await chromium.launch({channel: 'chrome', headless: true,
      args: ['--disable-background-networking', '--disable-component-update', '--disable-sync',
        '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']});
    for (const [name, viewport] of [['desktop', {width: 1440, height: 900}], ['mobile', {width: 390, height: 844}]]) {
      const context = await browser.newContext({viewport, isMobile: name === 'mobile', hasTouch: name === 'mobile', serviceWorkers: 'block'});
      const page = await context.newPage();
      const writes = [], failures = [], checks = [];
      const evidence = {name, viewport, browser: browser.version(), writes, failures, checks};
      results.chrome.push(evidence);
      let holdWrite, releaseWrite, readbackFault = false, writeFault = false;
      page.on('pageerror', error => failures.push(error.message));
      page.on('dialog', dialog => dialog.accept());
      await context.routeWebSocket('**/socket.io/**', socket => {
        socket.send('0' + JSON.stringify({sid: 'synthetic', upgrades: [], pingInterval: 25000, pingTimeout: 20000, maxPayload: 1000000}));
        socket.onMessage(message => {
          if (typeof message === 'string' && message.startsWith('40')) socket.send('40{"sid":"synthetic"}');
          if (message === '2') socket.send('3');
        });
      });
      await context.route('**/*', async requestRoute => {
        try {
          const request = requestRoute.request();
          const url = new URL(request.url());
          const json = (body, status = 200) => requestRoute.fulfill({status, json: body});
          assert.equal(url.origin, origin);
          if (url.pathname === '/api/v1/auth/browser-session') return await json({
            accessToken: 'SYNTHETIC_SESSION_SHELL', user: {sub: id(1), username: 'synthetic', fullName: 'ADMIN SINTÉTICO',
              roles: ['ADMIN'], permissions: ['document.view', 'sunat.configure', 'setup.manage'], scope: {kind: 'GLOBAL'}, authVersion: 1},
            serverNow: Date.now(), idleExpiresAt: Date.now() + 1800000,
          });
          if (url.pathname === '/api/v1/auth/browser-session/activity') return await json({serverNow: Date.now(), idleExpiresAt: Date.now() + 1800000});
          if (url.pathname === '/api/v1/documents/catalog/issuance') return await json({
            companies: [{id: 1, ruc, legalName: 'EMISOR SINTÉTICO', environment: 'BETA', active: true}],
            branches: [{id: id(2), companyId: 1, name: 'SEDE SINTÉTICA', code: 'S1', active: true, establishmentCode: '0001'}],
            emissionPoints: [], products: [],
          });
          if (!url.pathname.startsWith('/api/')) return await requestRoute.continue();
          assert.equal(url.pathname, uri, 'Unexpected API request');
          assert.equal(url.search, '');
          const method = request.method();
          assert(['GET', 'PUT'].includes(method));
          if (method === 'GET' && readbackFault) {
            readbackFault = false;
            return await json({message: 'La relectura sintética encontró un problema de autorización.'}, 403);
          }
          const payload = method === 'PUT' ? request.postDataJSON() : undefined;
          if (method === 'PUT' && writeFault) {
            writeFault = false;
            writes.push({status: 500, fault: 'synthetic-response'});
            return await json({message: 'TypeError: SYNTHETIC_RAW_EXCEPTION'}, 500);
          }
          if (method === 'PUT' && holdWrite) {
            holdWrite = false;
            await new Promise(resolve => { releaseWrite = resolve; });
          }
          const answer = await http('sunat', uri, method, payload);
          const body = await answer.json();
          if (method === 'PUT') writes.push({status: answer.status, code: body.code, message: body.message, payload});
          return await json(body, answer.status);
        } catch (error) {
          failures.push(error.message);
          await requestRoute.abort().catch(() => {});
        }
      });
      const dialog = page.getByRole('dialog', {name: 'Revisar habilitación de combustible'});
      const field = suffix => dialog.locator('#fuel-' + suffix);
      const submit = dialog.getByRole('button', {name: 'Agregar habilitación para la sede activa'});
      const alert = dialog.getByRole('alert');
      const shot = async (label, element) => {
        if (element) await element.evaluate(node => node.scrollIntoView({block: 'center'}));
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        if (await dialog.isVisible()) assert(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
        await page.screenshot({path: path.join(output, name + '-' + label + '.png')});
      };
      try {
        const baseline = await read();
        await page.goto(origin + '/guide-settings/review');
        await page.getByRole('combobox', {name: 'Emisor RUC activo'}).click();
        await page.getByRole('option', {name: /EMISOR SINTÉTICO/}).click();
        await page.getByRole('combobox', {name: 'Sede activa'}).click();
        await page.getByRole('option', {name: /SEDE SINTÉTICA/}).click();
        const existing = page.getByRole('heading', {name: 'DIESEL · Activa en preparación'});
        const review = page.getByRole('button', {name: 'Revisar nuevamente', exact: true});
        await expect(existing).toHaveCount(1);
        await page.getByRole('button', {name: 'Nueva habilitación revisada'}).click();
        await expect(field('profile-review')).toHaveValue('purchase');
        await field('route-review').selectOption('0');
        const existingValue = baseline.draft.approvals[0].value;
        await field('sender-rh').fill(existingValue.senderRegistration);
        await field('vehicle-review').selectOption(vehicle.plate);
        await field('vehicle-rh').fill(value.vehicleAuthorization);
        await field('validity').fill(date);
        for (const suffix of ['transit', 'evidence-url', 'evidence-sha']) await expect(field(suffix)).toHaveValue('');
        await field('review-confirmed').check();
        await field('geography').selectOption('SPECIAL_ZONE');
        await expect(field('review-confirmed')).not.toBeChecked();
        await field('review-confirmed').check();
        await expect(alert).toContainText('gestione la revisión documental externa');
        await expect(alert).toContainText('trayecto completo');
        await expect(submit).toBeDisabled();
        await expect(field('geography')).toHaveValue('SPECIAL_ZONE');
        assert.equal(writes.length, 0);
        await shot('declaracion-especial', dialog.locator('#fuel-geography-help'));
        checks.push('SPECIAL_ZONE actionable with saved approval behind, no PUT');

        await field('geography').selectOption('OUTSIDE_SPECIAL_ZONE');
        await field('route-review').selectOption('1');
        await expect(field('geography')).toHaveValue('OUTSIDE_SPECIAL_ZONE');
        await field('review-confirmed').check();
        await submit.click();
        await expect(alert).toContainText('Ruta de diésel/gasohol con régimen o controles especiales');
        await expect(alert).toContainText('Verifique los ubigeos de partida, llegada y tramos intermedios');
        await expect(field('geography')).toBeFocused();
        await expect(field('route-review')).toHaveValue('1');
        await expect(field('sender-rh')).toHaveValue(existingValue.senderRegistration);
        assert.equal(writes.at(-1).status, 400);
        assert.equal(writes.at(-1).code, 'GRE_APPROVAL_SPECIAL_GEOGRAPHY');
        assert.equal(writes.at(-1).payload.draft.approvals.at(-1).value.geography, 'OUTSIDE_SPECIAL_ZONE');
        await shot('ubigeo-especial-api', alert);
        checks.push('Real special endpoint rejection rendered next to geography, data retained');

        await field('route-review').selectOption('0');
        await field('vehicle-rh').clear();
        await expect(field('review-confirmed')).not.toBeChecked();
        await field('review-confirmed').check();
        await submit.click();
        await expect(alert).toHaveText('Complete el registro o autorización de hidrocarburos (3 a 50 caracteres)');
        assert.equal(writes.at(-1).status, 400);
        await shot('registro-rechazado-api', alert);
        await field('vehicle-rh').fill(value.vehicleAuthorization);
        await expect(alert).toHaveCount(0);
        await expect(field('review-confirmed')).not.toBeChecked();
        await submit.click();
        await expect(alert).toContainText('confirme la revisión requerida');
        assert.equal(writes.length, 2);
        await field('review-confirmed').check();
        await submit.click();
        await expect(alert).toContainText('use «Revisar nuevamente»');
        const stillSaved = await read();
        assert.equal(stillSaved.revision, baseline.revision);
        assert.equal(stillSaved.draft.approvals.length, 1);
        assert.equal(writes.at(-1).status, 400);
        await shot('duplicado-api', alert);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
        await expect(existing).toHaveCount(1);
        checks.push('Other real rejection, reconfirmation and exact duplicate guidance');

        await review.click();
        await expect(field('sender-rh')).toHaveValue(existingValue.senderRegistration);
        const editedRegistration = 'RH-AJUSTE-' + name.toUpperCase();
        await field('sender-rh').fill(editedRegistration);
        for (const suffix of ['transit', 'evidence-url', 'evidence-sha']) await expect(field(suffix)).toHaveValue('');
        await field('review-confirmed').check();
        const previous = await read();
        const remote = await write(previous, {...previous.draft, vehicles: previous.draft.vehicles.map(v => ({...v, registration: name === 'mobile' ? 'REG0000044' : 'REG0000043'}))});
        assert.equal(remote.status, 200);
        await submit.click();
        await expect(alert).toContainText('Otra persona cambió la preparación');
        await expect(field('sender-rh')).toHaveValue(editedRegistration);
        await expect(submit).toBeDisabled();
        assert.equal(writes.at(-1).status, 409);
        await shot('conflicto-api', alert);
        const closeForReview = dialog.getByRole('button', {name: 'Conservar cambios y revisar conflicto'});
        await closeForReview.click();
        await page.getByRole('button', {name: 'Consultar versión guardada'}).click();
        await page.getByRole('button', {name: 'Aplicar comparación y revisar'}).click();
        await review.click();
        await expect(field('sender-rh')).toHaveValue(editedRegistration);
        await expect(field('review-confirmed')).not.toBeChecked();
        await field('review-confirmed').check();
        checks.push('Real CAS conflict keeps data for explicit reconciliation and reconfirmation');

        holdWrite = true;
        await submit.click();
        const saving = dialog.getByRole('button', {name: 'Guardando…', exact: true});
        await expect(saving).toBeDisabled();
        await expect(field('sender-rh')).toBeDisabled();
        await expect.poll(() => typeof releaseWrite).toBe('function');
        await page.keyboard.press('Escape');
        await expect(dialog).toBeVisible();
        await shot('guardando', saving);
        readbackFault = name === 'desktop';
        releaseWrite();
        if (name === 'desktop') {
          await expect(alert).toContainText('La relectura sintética encontró un problema');
          await expect(submit).toBeDisabled();
          await expect(field('sender-rh')).toHaveValue(editedRegistration);
          await closeForReview.click();
          await page.getByRole('button', {name: 'Consultar versión guardada'}).click();
          await page.getByRole('button', {name: 'Conservar edición guardada'}).click();
          await page.getByRole('button', {name: 'Aplicar comparación y revisar'}).click();
          checks.push('PUT success plus readback failure remains locked and does not re-submit');
        } else {
          await expect(dialog).toHaveCount(0);
          await expect(page.getByRole('status').filter({hasText: 'Guardado y releído. El catálogo fiscal no cambió.'})).toBeVisible();
        }
        const final = await read();
        assert.equal(final.catalogueRevision, 0);
        assert.equal(final.revision, remote.body.revision + 1);
        assert.equal(final.draft.approvals.length, 1);
        assert.equal(final.draft.approvals[0].id, approval.id);
        assert.equal(final.draft.approvals[0].value.senderRegistration, editedRegistration);
        assert.notEqual(final.draft.approvals[0].reviewId, baseline.draft.approvals[0].reviewId);
        const sent = writes.at(-1).payload.draft.approvals[0];
        assert.deepEqual(sent.value.routeUbigeos, value.routeUbigeos);
        assert(!Object.hasOwn(sent.value, 'sourceUrl') && !Object.hasOwn(sent.value, 'sourceSha256'));
        assert.equal(sent.operatorReviewConfirmed, true);
        assert.deepEqual(writes.map(w => w.status), [400, 400, 400, 409, 200]);
        assert.deepEqual(failures, []);
        await shot('preparacion-releida');
        checks.push('Positive optional fields empty, stable approval ID, append-only revisions, no publication');
        if (name === 'desktop') {
          await review.click();
          await field('sender-rh').fill('RH-RESPUESTA-INCIERTA');
          await field('review-confirmed').check();
          writeFault = true;
          await submit.click();
          await expect(alert).toHaveText('No se pudo confirmar el guardado. Consulte la versión guardada antes de volver a enviar.');
          await expect(dialog.getByText(/SYNTHETIC_RAW_EXCEPTION/)).toHaveCount(0);
          await expect(field('sender-rh')).toHaveValue('RH-RESPUESTA-INCIERTA');
          await expect(submit).toBeDisabled();
          assert.equal((await read()).revision, final.revision);
          assert.deepEqual(failures, []);
          await shot('error-interno', alert);
          checks.push('Unexpected HTTP 500 is shown safely with the retained draft locked');
        }
      } catch (error) {
        evidence.error = error.stack;
        await page.screenshot({path: path.join(output, name + '-failure.png')}).catch(() => {});
        throw error;
      } finally {
        releaseWrite?.();
        await context.close();
      }
    }
    assert.equal((await read()).catalogueRevision, 0);
    result.checks.push('real-save-and-Chrome-desktop-mobile-no-publish');
  } finally {
    await browser?.close();
    stop();
  }
};

main({enabled: false, output, work})
  .catch(error => { console.error(error); process.exitCode = 1; })
  .finally(() => fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n'));
