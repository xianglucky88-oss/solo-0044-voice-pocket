// Pure loop helpers are product code and can also be imported by browser
// modules through a server route or by Node tests.  This web-local alias keeps
// workbench playback code next to the UI without duplicating the math.
export * from '../product/loop.mjs';
export { default } from '../product/loop.mjs';
