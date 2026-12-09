// The modules are served from the Health Check root under either public mount.
const root = new URL('.', import.meta.url).pathname.replace(/\/$/, '');
export const appPath = path => root + path;
export const embedded = root !== '';
