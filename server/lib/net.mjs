// 中控台只监听本机。这里两道保护：
// 1. 浏览器带来的 Host 只认本机地址（防止别的网页借浏览器打进来）；
// 2. 从本机回环地址来的才算「在 Mac 上」，控制类接口（启停服务、存储操作、填网站密码）只认这种。
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export const isLoopback = address => LOOPBACK.has(address);

export function hostAllowed(host, port) {
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`].includes(String(host || '').toLowerCase());
}
