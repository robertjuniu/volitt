// Carregado com `node --import` antes de cada arquivo de teste (veja scripts.test no package.json).
// Os hooks entram primeiro; o shim de window vem por import dinâmico para já passar por eles.
// Os dois .mts carregam antes dos hooks: a extensão já diz que são ESM e evita o aviso de formato do Node.
import './hooks.mts'

await import('./window.ts')
