// <webview> do Electron (prévia de sites) no JSX.
import 'react'
declare module 'react' { namespace JSX { interface IntrinsicElements { webview: any } } }
