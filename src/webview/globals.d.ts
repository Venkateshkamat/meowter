/* Globals of the break webview: the VS Code API, and the shared modules scripts/bundle-webview.js prepends as objects. */
declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
declare const CatArt: typeof import('../catArt');
declare const CatStyles: typeof import('../catStyles');
declare const VisitorArt: typeof import('../visitorArt');
