// Política de endereços da janela, da prévia e dos links (E3 · T11). Valores sintéticos: domínios reservados
// (example.com, .test, .invalid) e caminhos que não existem; nada é aberto nem carregado.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { appOrigin, isAppUrl, isLoopbackHost, linkPolicy, previewPolicy } from '../src/shared/url-policy.ts'

describe('prévia: só este computador e .html local', () => {
  test('aceita localhost, *.localhost, 127.x e [::1] em http e https, com porta e caminho', () => {
    for (const u of ['http://localhost:3000/', 'https://localhost', 'http://app.localhost:5173/x?y=1', 'http://127.0.0.1:8080', 'http://127.1.2.3/', 'http://[::1]:4000/a'])
      assert.equal(previewPolicy(u).ok, true, u)
  })

  test('o parse decide o host: prefixo parecido com localhost não engana', () => {
    for (const u of ['http://localhost.example.com/', 'http://example.com/localhost', 'http://127.0.0.1.example.test/'])
      assert.deepEqual(previewPolicy(u), { ok: false, reason: 'remote' }, u)
    // "localhost@" é nome de usuário, não host: recusado antes de olhar o host.
    assert.deepEqual(previewPolicy('http://localhost@example.com/'), { ok: false, reason: 'credentials' })
    // Formas numéricas de 127.0.0.1 são normalizadas pelo parse e continuam locais.
    assert.equal(previewPolicy('http://2130706433:3000/').ok, true)
  })

  test('recusa site remoto, usuário ou senha no endereço e outros protocolos', () => {
    assert.deepEqual(previewPolicy('https://example.com/'), { ok: false, reason: 'remote' })
    assert.deepEqual(previewPolicy('http://user:pw@localhost:3000/'), { ok: false, reason: 'credentials' })
    for (const u of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'ftp://localhost/', 'chrome://gpu', 'devtools://devtools/x'])
      assert.deepEqual(previewPolicy(u), { ok: false, reason: 'scheme' }, u)
    for (const u of ['', '   ', 'não é url', 42, null, undefined]) assert.deepEqual(previewPolicy(u), { ok: false, reason: 'invalid' }, String(u))
  })

  test('arquivo: só .html/.htm sem host; pasta de rede disfarçada é recusada', () => {
    assert.equal(previewPolicy('file:///C:/fixtures/site/index.html').ok, true)
    assert.equal(previewPolicy('file:///C:/fixtures/site/INDEX.HTM').ok, true)
    assert.deepEqual(previewPolicy('file:///C:/fixtures/site/app.js'), { ok: false, reason: 'file_type' })
    assert.deepEqual(previewPolicy('file://server.invalid/share/index.html'), { ok: false, reason: 'remote_file' })
    assert.deepEqual(previewPolicy('file:////server.invalid/share/index.html'), { ok: false, reason: 'invalid' })
    assert.deepEqual(previewPolicy('file:///C:/fixtures/a.exe:x.html'), { ok: false, reason: 'invalid' })
  })

  test('isLoopbackHost confere os octetos', () => {
    assert.equal(isLoopbackHost('127.0.0.1'), true)
    assert.equal(isLoopbackHost('127.0.0.256'), false)
    assert.equal(isLoopbackHost('128.0.0.1'), false)
    assert.equal(isLoopbackHost('LOCALHOST.'), true)
  })
})

describe('links: política explícita antes de abrir fora do app', () => {
  test('http(s) e e-mail abrem no programa padrão', () => {
    assert.deepEqual(linkPolicy('https://example.com/docs?q=1#a'), { action: 'open', url: 'https://example.com/docs?q=1#a' })
    assert.deepEqual(linkPolicy('mailto:someone@example.com'), { action: 'open', url: 'mailto:someone@example.com' })
  })

  test('arquivo local: documento abre; executável e desconhecido só aparecem na pasta', () => {
    assert.equal(linkPolicy('file:///C:/fixtures/relatorio.pdf').action, 'open')
    assert.equal(linkPolicy('file:///C:/fixtures/site/index.html').action, 'open')
    for (const f of ['app.exe', 'script.bat', 'setup.msi', 'atalho.lnk', 'macro.ps1', 'sem-extensao', 'nome.html.']) {
      const d = linkPolicy(`file:///C:/fixtures/${f}`)
      assert.equal(d.action, 'reveal', f)
      assert.equal(d.action === 'reveal' && d.path, `C:/fixtures/${f}`)
    }
    assert.deepEqual(linkPolicy('file:///C:/fixtures/com%20espa%C3%A7o.exe'), { action: 'reveal', path: 'C:/fixtures/com espaço.exe' })
  })

  test('nega protocolos de sistema, pasta de rede e endereço com senha', () => {
    for (const u of ['javascript:alert(1)', 'vbscript:x', 'ms-settings:privacy', 'search-ms:query=x', 'data:text/html,x', 'custom-app://open'])
      assert.deepEqual(linkPolicy(u), { action: 'deny', reason: 'scheme' }, u)
    assert.deepEqual(linkPolicy('file://server.invalid/share/x.pdf'), { action: 'deny', reason: 'remote_file' })
    assert.deepEqual(linkPolicy('https://user:pw@example.com/'), { action: 'deny', reason: 'credentials' })
    assert.deepEqual(linkPolicy('file:///C:/fixtures/a.txt:stream.exe'), { action: 'deny', reason: 'invalid' })
  })
})

describe('origem do próprio app', () => {
  const pkg = appOrigin(undefined, 'file:///C:/Program%20Files/Volitt/resources/app.asar/out/renderer/index.html')
  const dev = appOrigin('http://localhost:5173/', 'file:///ignorado/index.html')

  test('desenvolvimento: protocolo, host e porta exatos', () => {
    assert.deepEqual(dev, { kind: 'dev', origin: 'http://localhost:5173' })
    assert.equal(isAppUrl('http://localhost:5173/', dev), true)
    assert.equal(isAppUrl('http://localhost:5173/#/x?y', dev), true)
    for (const u of ['http://localhost:5174/', 'https://localhost:5173/', 'http://127.0.0.1:5173/', 'http://localhost.example.com:5173/', 'file:///C:/x/index.html'])
      assert.equal(isAppUrl(u, dev), false, u)
  })

  test('empacotado: só o index.html conhecido (consulta e fragmento não contam, caixa do caminho não importa)', () => {
    assert.equal(pkg.kind, 'file')
    assert.equal(isAppUrl('file:///C:/Program%20Files/Volitt/resources/app.asar/out/renderer/index.html', pkg), true)
    assert.equal(isAppUrl('file:///c:/program files/volitt/resources/app.asar/out/renderer/index.html#/conv?x=1', pkg), true)
    for (const u of ['file:///C:/Program%20Files/Volitt/resources/app.asar/out/renderer/outra.html', 'file:///C:/Users/x/Downloads/index.html',
      'file://server.invalid/C:/Program%20Files/Volitt/resources/app.asar/out/renderer/index.html', 'http://localhost:5173/'])
      assert.equal(isAppUrl(u, pkg), false, u)
  })

  test('servidor de desenvolvimento fora deste computador não vale: cai no arquivo (falha fechada)', () => {
    const o = appOrigin('http://example.com:5173/', 'file:///C:/app/out/renderer/index.html')
    assert.equal(o.kind, 'file')
    assert.equal(isAppUrl('http://example.com:5173/', o), false)
  })
})
