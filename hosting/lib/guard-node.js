'use strict';
// Network and process guard for Node bots. Preloaded into every bot process (and every Node/Python child it
// starts) with `--require`. It replaces the outbound firewall on hosts that do not allow one:
//  - no connections to loopback, private, link-local or metadata addresses (except the bot's own web port)
//  - no connections to mail, SSH, telnet, IRC or mining ports; no unix sockets
//  - limits for new connections and UDP packets per second
//  - no shells and no programs other than Node and Python; children always inherit this guard
// It is one of several layers: the runner also watches the real sockets of every bot from outside.
(function () {
  try {
    const net = require('net'), dns = require('dns'), dgram = require('dgram'), cpm = require('child_process'), path = require('path'), fs = require('fs');
    const OWN_PORT = Number(process.env.PORT) || 0;
    const APPDIR = (() => { try { return fs.realpathSync(process.cwd()); } catch { return process.cwd(); } })();
    const BAD_PORTS = new Set([22, 23, 25, 465, 587, 2525, 6666, 6667, 6697, 3333, 4444, 5555, 7777, 14433, 14444, 45700]);
    const GUARD_OPTS = process.env.NODE_OPTIONS || '';
    const PYPATH = process.env.PYTHONPATH || '';
    const fail = (m) => { const e = new Error('Blocked by the Emerald Hosting network policy: ' + m); e.code = 'EGUARD'; return e; };

    // ---------- address checks ----------
    function v4Blocked(a, b, c) {
      return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 0 && c === 0) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
    }
    function parseV6(ip) {
      let s = String(ip).toLowerCase(); const z = s.indexOf('%'); if (z >= 0) s = s.slice(0, z);
      const m4 = /^(.*:)(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
      if (m4) s = m4[1] + ((+m4[2] << 8) | +m4[3]).toString(16) + ':' + ((+m4[4] << 8) | +m4[5]).toString(16);
      const parts = s.split('::'); if (parts.length > 2) return null;
      const head = parts[0] ? parts[0].split(':') : [], tail = parts.length === 2 && parts[1] ? parts[1].split(':') : [];
      const fill = 8 - head.length - tail.length; if (parts.length === 1 ? head.length !== 8 : fill < 0) return null;
      const all = parts.length === 1 ? head : head.concat(Array(fill).fill('0'), tail);
      const w = all.map((x) => parseInt(x || '0', 16)); return w.some((x) => !(x >= 0 && x <= 0xffff)) ? null : w;
    }
    function ipBlocked(ip) {
      if (net.isIPv4(ip)) { const p = ip.split('.').map(Number); return v4Blocked(p[0], p[1], p[2]); }
      if (net.isIPv6(ip)) {
        const w = parseV6(ip); if (!w) return true;
        if (w.every((x) => x === 0) || (w.slice(0, 7).every((x) => x === 0) && w[7] === 1)) return true; // :: and ::1
        if ((w[0] & 0xfe00) === 0xfc00 || (w[0] & 0xffc0) === 0xfe80 || (w[0] & 0xffc0) === 0xfec0 || (w[0] & 0xff00) === 0xff00) return true; // ULA, link-local, site-local, multicast
        if (w.slice(0, 5).every((x) => x === 0) && (w[5] === 0xffff || w[5] === 0)) return v4Blocked(w[6] >> 8, w[6] & 255, w[7] >> 8); // ::ffff:a.b.c.d and ::a.b.c.d
        if (w[0] === 0x64 && w[1] === 0xff9b) return v4Blocked(w[6] >> 8, w[6] & 255, w[7] >> 8); // NAT64
        if (w[0] === 0x2002) return v4Blocked(w[1] >> 8, w[1] & 255, w[2] & 255); // 6to4
        return false;
      }
      return true;
    }
    const isLoop = (ip) => (net.isIPv4(ip) && ip.startsWith('127.')) || ip === '::1' || /^::ffff:127\./i.test(ip);
    const mayReach = (ip, port) => !ipBlocked(ip) || (OWN_PORT && Number(port) === OWN_PORT && isLoop(ip));

    // ---------- rate limits ----------
    const bucket = (rate, burst) => { let tokens = burst, t = Date.now(); return () => { const n = Date.now(); tokens = Math.min(burst, tokens + (n - t) * rate / 1000); t = n; if (tokens < 1) return false; tokens -= 1; return true; }; };
    const connOk = bucket(40, 80), udpOk = bucket(2000, 4000);

    // ---------- TCP ----------
    const origConnect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function (...args) {
      let n;
      try {
        n = Array.isArray(args[0]) ? args[0] : net._normalizeArgs(args);
        const o = Object.assign({}, n[0]);
        if (o.path) throw fail('unix sockets are not allowed');
        const port = Number(o.port);
        if (BAD_PORTS.has(port)) throw fail('port ' + port + ' is not allowed');
        if (!connOk()) throw fail('too many new connections per second');
        const host = String(o.host || 'localhost').replace(/^\[|\]$/g, '');
        if (net.isIP(host)) { if (!mayReach(host, port)) throw fail('private and internal addresses are not allowed'); }
        else {
          const lookup = o.lookup || dns.lookup;
          o.lookup = function (h, opts, cb) {
            if (typeof opts === 'function') { cb = opts; opts = {}; }
            lookup.call(this, h, opts, (err, addr, fam) => {
              if (err) return cb(err);
              const list = Array.isArray(addr) ? addr : [{ address: addr, family: fam }];
              for (const a of list) if (!mayReach(a.address, port)) return cb(fail('this name points to a private or internal address'));
              cb(null, addr, fam);
            });
          };
        }
        const n2 = [o, n[1]];
        for (const s of Object.getOwnPropertySymbols(n)) n2[s] = n[s];
        return origConnect.call(this, n2);
      } catch (e) {
        if (e && e.code === 'EGUARD') { process.nextTick(() => this.destroy(e)); return this; }
        return origConnect.apply(this, args);
      }
    };

    // ---------- UDP ----------
    function udpCheck(self, orig, address, port, run) {
      if (BAD_PORTS.has(Number(port))) throw fail('port ' + port + ' is not allowed');
      if (!udpOk()) throw fail('too many packets per second');
      if (address === undefined || address === null) return run(undefined);
      const host = String(address);
      if (net.isIP(host)) { if (!mayReach(host, port)) throw fail('private and internal addresses are not allowed'); return run(host); }
      dns.lookup(host, { all: true }, (err, list) => {
        if (err || !list.length || list.some((a) => !mayReach(a.address, port))) return run(null, fail('this name points to a private or internal address'));
        run(list[0].address);
      });
    }
    const isConnected = (sock) => { try { sock.remoteAddress(); return true; } catch { return false; } };
    const origSend = dgram.Socket.prototype.send;
    dgram.Socket.prototype.send = function (msg, ...rest) {
      let cb = typeof rest[rest.length - 1] === 'function' ? rest.pop() : null;
      const offs = typeof rest[0] === 'number' && typeof rest[1] === 'number' && typeof rest[2] === 'number';
      const port = offs ? rest[2] : rest[0], addr = offs ? rest[3] : rest[1];
      try {
        const self = this;
        udpCheck(self, origSend, addr === undefined ? (isConnected(self) ? undefined : '127.0.0.1') : addr, port, (ip, err) => {
          if (err) { if (cb) process.nextTick(cb, err); else self.emit('error', err); return; }
          const a2 = rest.slice(); if (ip !== undefined) a2[offs ? 3 : 1] = ip;
          origSend.call(self, msg, ...a2, ...(cb ? [cb] : []));
        });
      } catch (e) { if (cb) process.nextTick(cb, e); else process.nextTick(() => this.emit('error', e)); }
    };
    const origUdpConnect = dgram.Socket.prototype.connect;
    dgram.Socket.prototype.connect = function (port, address, cb) {
      try { udpCheck(this, origUdpConnect, address || '127.0.0.1', port, (ip, err) => { if (err) return this.emit('error', err); origUdpConnect.call(this, port, ip, cb); }); }
      catch (e) { process.nextTick(() => this.emit('error', e)); }
    };

    // ---------- child processes: only Node and Python, never a shell, always with this guard ----------
    const ALLOW = /^(node|nodejs|python|python3|python3\.\d+)$/;
    const PY_BAD_FLAG = /^-[A-Za-z]*[ISEs]/;
    function checkProc(file, args, shell) {
      if (shell) throw fail('shell commands are disabled; start a program directly (Node or Python only)');
      const f = String(file || ''), base = path.basename(f);
      const inApp = path.isAbsolute(f) && f.startsWith(APPDIR + path.sep + 'node_modules' + path.sep);
      if (!ALLOW.test(base) && !inApp) throw fail('starting "' + base + '" is not allowed (only Node and Python programs can be started)');
      if (/^python/.test(base) && (args || []).some((a) => typeof a === 'string' && PY_BAD_FLAG.test(a))) throw fail('this Python option is not allowed');
    }
    function withGuardEnv(env) {
      const e = Object.assign({}, env || process.env);
      e.NODE_OPTIONS = GUARD_OPTS; if (PYPATH) e.PYTHONPATH = PYPATH; if (process.env.PORT) e.PORT = process.env.PORT;
      return e;
    }
    const CP = cpm.ChildProcess, origSpawn = CP.prototype.spawn;
    CP.prototype.spawn = function (options) {
      checkProc(options.file, options.args && options.args.slice(1), false);
      const keep = (options.envPairs || []).filter((p) => !/^(NODE_OPTIONS|PYTHONPATH|PORT)=/.test(p));
      const g = withGuardEnv({});
      options.envPairs = keep.concat(['NODE_OPTIONS=' + g.NODE_OPTIONS], g.PYTHONPATH ? ['PYTHONPATH=' + g.PYTHONPATH] : [], g.PORT ? ['PORT=' + g.PORT] : []);
      return origSpawn.call(this, options);
    };
    const origSpawnSync = cpm.spawnSync, origExecFileSync = cpm.execFileSync, origExecSync = cpm.execSync;
    cpm.spawnSync = function (file, args, opts) {
      if (!Array.isArray(args)) { opts = args; args = []; }
      checkProc(file, args, opts && opts.shell);
      return origSpawnSync.call(this, file, args, Object.assign({}, opts, { env: withGuardEnv(opts && opts.env) }));
    };
    cpm.execFileSync = function (file, args, opts) {
      if (!Array.isArray(args)) { opts = args; args = []; }
      checkProc(file, args, opts && opts.shell);
      return origExecFileSync.call(this, file, args, Object.assign({}, opts, { env: withGuardEnv(opts && opts.env) }));
    };
    cpm.execSync = function () { throw fail('shell commands are disabled; start a program directly (Node or Python only)'); };

    // ---------- internal escape hatches ----------
    const BAD_BINDINGS = new Set(['tcp_wrap', 'udp_wrap', 'pipe_wrap', 'cares_wrap', 'process_wrap', 'spawn_sync', 'stream_wrap', 'tls_wrap', 'js_stream', 'tty_wrap']);
    const origBinding = process.binding;
    process.binding = function (name) { if (BAD_BINDINGS.has(name)) throw fail('process.binding("' + name + '") is disabled'); return origBinding.apply(this, arguments); };
    const origDlopen = process.dlopen;
    process.dlopen = function (mod, file) { if (!/[\\/]node_modules[\\/]/.test(String(file))) throw fail('native modules can only be loaded from node_modules'); return origDlopen.apply(this, arguments); };
  } catch (e) { /* never stop the bot because the guard itself failed to load; the runner watches the sockets too */ }
})();
