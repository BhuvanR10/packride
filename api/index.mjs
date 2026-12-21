import server from '../server/index.mjs';

// Vercel Functions on Fluid Compute serve both HTTP (/api/*) and WebSocket (/ws)
// directly from this exported Node.js http.Server.
export default server;
