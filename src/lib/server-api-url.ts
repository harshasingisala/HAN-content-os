export function sameOriginApiPath(path: string) {
  const target = new URL(path, 'https://han.invalid')
  if (target.origin !== 'https://han.invalid' || !target.pathname.startsWith('/api/') ||
      target.username || target.password || target.hash) {
    throw new Error('Use a same-origin application API route.')
  }
  return target.pathname + target.search
}
