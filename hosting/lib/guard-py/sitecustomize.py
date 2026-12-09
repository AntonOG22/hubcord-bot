# Network and process guard for Python bots (loaded automatically through PYTHONPATH, see guard-node.js).
# No connections to private/internal addresses (except the bot's own web port), no mail/SSH/IRC/mining ports,
# no unix sockets, rate limits, no shells, only Node/Python may be started, and every child keeps this guard.
def _emerald_guard():
    import os, sys, time, ipaddress
    import _socket as _s
    import _thread

    OWN = int(os.environ.get('PORT') or 0)
    BAD = {22, 23, 25, 465, 587, 2525, 6666, 6667, 6697, 3333, 4444, 5555, 7777, 14433, 14444, 45700}
    NODE_OPTIONS = os.environ.get('NODE_OPTIONS', '')
    PYPATH = os.environ.get('PYTHONPATH', '')
    PORT_ENV = os.environ.get('PORT', '')
    getaddrinfo = _s.getaddrinfo
    AF_UNIX = getattr(_s, 'AF_UNIX', None)

    class Blocked(OSError):
        pass

    def fail(msg):
        return Blocked('Blocked by the Emerald Hosting network policy: ' + msg)

    def ip_blocked(ip):
        try:
            a = ipaddress.ip_address(ip.split('%')[0])
        except ValueError:
            return True
        m = getattr(a, 'ipv4_mapped', None)
        if m is not None:
            a = m
        if getattr(a, 'sixtofour', None) is not None:
            if ip_blocked(str(a.sixtofour)):
                return True
        return (a.is_private or a.is_loopback or a.is_link_local or a.is_multicast or a.is_reserved
                or a.is_unspecified or (a.version == 4 and ipaddress.ip_address('100.64.0.0') <= a <= ipaddress.ip_address('100.127.255.255')))

    def may_reach(ip, port):
        if not ip_blocked(ip):
            return True
        try:
            a = ipaddress.ip_address(ip.split('%')[0])
            a = getattr(a, 'ipv4_mapped', None) or a
            return bool(OWN) and int(port) == OWN and a.is_loopback
        except Exception:
            return False

    class Bucket:
        def __init__(self, rate, burst):
            self.rate, self.burst, self.tokens, self.t = rate, burst, burst, time.monotonic()
            self.lock = _thread.allocate_lock()

        def take(self):
            with self.lock:
                n = time.monotonic()
                self.tokens = min(self.burst, self.tokens + (n - self.t) * self.rate)
                self.t = n
                if self.tokens < 1:
                    return False
                self.tokens -= 1
                return True

    conn_ok, udp_ok = Bucket(40, 80), Bucket(2000, 4000)

    def resolve_checked(host, port, family):
        if isinstance(host, (bytes, bytearray)):
            host = host.decode('idna')
        host = host or 'localhost'
        try:
            ipaddress.ip_address(host.split('%')[0])
            ips = [host]
        except ValueError:
            infos = getaddrinfo(host, port, family if family in (_s.AF_INET, _s.AF_INET6) else 0, _s.SOCK_STREAM)
            ips = [i[4][0] for i in infos]
            if not ips:
                raise fail('the name could not be resolved')
        for ip in ips:
            if not may_reach(ip, port):
                raise fail('private and internal addresses are not allowed')
        return ips[0]

    def check(sock, address, udp=False):
        if AF_UNIX is not None and sock.family == AF_UNIX:
            raise fail('unix sockets are not allowed')
        if not isinstance(address, tuple) or len(address) < 2:
            raise fail('unsupported address')
        host, port = address[0], address[1]
        if int(port) in BAD:
            raise fail('port %s is not allowed' % port)
        if not (udp_ok if udp else conn_ok).take():
            raise fail('too many ' + ('packets' if udp else 'new connections') + ' per second')
        ip = resolve_checked(host, port, sock.family)
        return (ip,) + tuple(address[1:])

    orig = _s.socket

    class GuardedSocket(orig):
        __slots__ = ()

        def connect(self, address):
            return orig.connect(self, check(self, address))

        def connect_ex(self, address):
            try:
                a = check(self, address)
            except Blocked:
                return 13  # EACCES
            return orig.connect_ex(self, a)

        def sendto(self, data, *rest):
            address = rest[-1]
            a = check(self, address, udp=True)
            return orig.sendto(self, data, *rest[:-1], a)

        def sendmsg(self, buffers, *rest):
            if len(rest) >= 3 and rest[2] is not None:
                rest = list(rest)
                rest[2] = check(self, rest[2], udp=True)
            return orig.sendmsg(self, buffers, *rest)

    GuardedSocket.__name__ = 'socket'
    GuardedSocket.__qualname__ = 'socket'
    _s.socket = GuardedSocket
    try:
        _s.SocketType = GuardedSocket
    except Exception:
        pass

    # ---------- no native-code escape hatches ----------
    class _Deny:
        BAD = {'ctypes', '_ctypes', 'cffi', '_cffi_backend'}

        @classmethod
        def find_spec(cls, name, path=None, target=None):
            if name.split('.')[0] in cls.BAD:
                raise ImportError('%s is disabled on Emerald Hosting' % name)
            return None

    sys.meta_path.insert(0, _Deny)

    # ---------- child processes ----------
    import re
    allow = re.compile(r'^(node|nodejs|python|python3|python3\.\d+)$')
    badflag = re.compile(r'^-[A-Za-z]*[ISEs]')
    app = os.path.realpath(os.getcwd())

    def check_proc(file, args):
        f = os.fsdecode(file) if file is not None else ''
        base = os.path.basename(f)
        in_app = os.path.isabs(f) and os.path.realpath(f).startswith(app + os.sep + 'node_modules' + os.sep)
        if not allow.match(base) and not in_app:
            raise fail('starting "%s" is not allowed (only Node and Python programs can be started)' % base)
        if base.startswith('python'):
            for a in (args or [])[1:]:
                if isinstance(a, (str, bytes)) and badflag.match(os.fsdecode(a)):
                    raise fail('this Python option is not allowed')

    def guard_env(env_list):
        keep = [e for e in (env_list if env_list is not None else [b'%s=%s' % (k, v) for k, v in os.environb.items()])
                if not re.match(rb'^(NODE_OPTIONS|PYTHONPATH|PORT)=', e)]
        keep.append(b'NODE_OPTIONS=' + NODE_OPTIONS.encode())
        if PYPATH:
            keep.append(b'PYTHONPATH=' + os.fsencode(PYPATH))
        if PORT_ENV:
            keep.append(b'PORT=' + PORT_ENV.encode())
        return keep

    try:
        import _posixsubprocess as ps
        _fe = ps.fork_exec

        def fork_exec(args, executable_list, *rest):
            check_proc(executable_list[0] if executable_list else (args[0] if args else ''), list(args or []))
            rest = list(rest)
            # fork_exec(args, executable_list, close_fds, fds_to_keep, cwd, env_list, ...)
            rest[3] = guard_env(rest[3])
            return _fe(args, executable_list, *rest)
        ps.fork_exec = fork_exec
    except Exception:
        pass

    def deny_exec(*a, **k):
        raise fail('starting programs this way is not allowed')

    for name in ('system', 'popen', 'execl', 'execle', 'execlp', 'execlpe', 'execv', 'execve', 'execvp', 'execvpe',
                 'spawnl', 'spawnle', 'spawnlp', 'spawnlpe', 'spawnv', 'spawnve', 'spawnvp', 'spawnvpe',
                 'posix_spawn', 'posix_spawnp'):
        if hasattr(os, name):
            setattr(os, name, deny_exec)
    try:
        import posix
        for name in ('system', 'execv', 'execve', 'posix_spawn'):
            if hasattr(posix, name):
                setattr(posix, name, deny_exec)
    except Exception:
        pass


try:
    _emerald_guard()
except Exception:
    pass
del _emerald_guard
