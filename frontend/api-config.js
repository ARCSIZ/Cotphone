// Set this once for a staging copy. Local previews use a local API.
window.CotphoneApiBase = ['localhost', '127.0.0.1'].includes(location.hostname)
  ? 'http://localhost:3000'
  : 'https://cotphone.fly.dev';
