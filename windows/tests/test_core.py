#!/usr/bin/env python3
"""Test de onderdelen van QRkluis Ontvanger die niet aan Windows vastzitten.

Start CoreHarness (dotnet) en praat ermee als:
  - de virtuele USB-controller (een eigen USB/IP-client, zoals usbip-win2 dat doet),
  - een TCP-client,
  - een WebSocket-client (met en zonder toegestane Origin).

Gebruik: python3 test_core.py <pad naar CoreHarness.dll of .exe>
"""
import base64, hashlib, json, os, socket, struct, subprocess, sys, time

failures = 0


def check(cond, msg):
    global failures
    print(("ok   " if cond else "FOUT ") + msg)
    if not cond:
        failures += 1


def recv_exact(s, n):
    b = b""
    while len(b) < n:
        c = s.recv(n - len(b))
        if not c:
            raise EOFError("verbinding gesloten")
        b += c
    return b


class Harness:
    def __init__(self, path):
        cmd = ["dotnet", path] if path.endswith(".dll") else [path]
        self.p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8", bufsize=1)
        line = self.p.stdout.readline().split()
        assert line[0] == "READY", line
        self.usbip, self.tcp, self.ws = map(int, line[1:4])

    def cmd(self, line):
        self.p.stdin.write(line + "\n")
        self.p.stdin.flush()
        return self.p.stdout.readline().strip()

    def close(self):
        self.p.stdin.close()
        self.p.wait(5)


# ---------------- USB/IP ----------------

def op(port, code, body=b""):
    s = socket.create_connection(("127.0.0.1", port), timeout=5)
    s.sendall(struct.pack(">HHI", 0x0111, code, 0) + body)
    return s


class UsbIp:
    def __init__(self, port):
        self.s = op(port, 0x8003, b"1-1".ljust(32, b"\0"))
        ver, code, status = struct.unpack(">HHI", recv_exact(self.s, 8))
        assert code == 0x0003 and status == 0, (code, status)
        self.udev = recv_exact(self.s, 312)
        self.seq = 0

    def submit(self, ep, dir_in, length, setup=b"\0" * 8, data=b""):
        self.seq += 1
        hdr = struct.pack(">IIIII", 1, self.seq, 0x10001, 1 if dir_in else 0, ep)
        hdr += struct.pack(">IiiiI", 0, length, 0, -1, 0) + setup
        self.s.sendall(hdr + (data if not dir_in else b""))
        return self.seq

    def unlink(self, victim):
        self.seq += 1
        hdr = struct.pack(">IIIII", 2, self.seq, 0x10001, 0, 0) + struct.pack(">I", victim) + b"\0" * 24
        self.s.sendall(hdr)
        return self.seq

    def recv(self):
        h = recv_exact(self.s, 48)
        cmd, seq = struct.unpack(">II", h[:8])
        status, actual, _sf, npk, _ec = struct.unpack(">iiiii", h[20:40])
        data = b""
        if cmd == 3 and actual > 0 and self._dir_in.get(seq, False):
            data = recv_exact(self.s, actual)
        return cmd, seq, status, actual, data, npk

    _dir_in = {}

    def control_in(self, bmreq, breq, value, index, length):
        setup = struct.pack("<BBHHH", bmreq, breq, value, index, length)
        seq = self.submit(0, True, length, setup)
        self._dir_in[seq] = True
        return self.expect(seq)

    def control_out(self, bmreq, breq, value, index, data=b""):
        setup = struct.pack("<BBHHH", bmreq, breq, value, index, len(data))
        seq = self.submit(0, False, len(data), setup, data)
        return self.expect(seq)

    def bulk_in(self, length):
        seq = self.submit(2, True, length)
        self._dir_in[seq] = True
        return seq

    def expect(self, seq):
        cmd, rseq, status, actual, data, npk = self.recv()
        assert rseq == seq, (rseq, seq)
        return status, data


def test_usbip(h):
    # Apparatenlijst (zoals `usbip list -r 127.0.0.1`)
    s = op(h.usbip, 0x8005)
    ver, code, status, ndev = struct.unpack(">HHII", recv_exact(s, 12))
    udev = recv_exact(s, 312)
    ifs = recv_exact(s, 8)
    s.close()
    check(code == 0x0005 and status == 0 and ndev == 1, "devlist: één apparaat")
    check(udev[256:259] == b"1-1", "devlist: busid 1-1")
    vid, pid = struct.unpack(">HH", udev[300:304])
    check((vid, pid) == (0x1209, 0x0001), "devlist: VID/PID 1209:0001")
    check(udev[311] == 2 and ifs == bytes([2, 2, 1, 0, 0x0A, 0, 0, 0]), "devlist: CDC-interfaces")

    # Verkeerde busid
    s = op(h.usbip, 0x8003, b"9-9".ljust(32, b"\0"))
    _, code, status = struct.unpack(">HHI", recv_exact(s, 8))
    s.close()
    check(code == 0x0003 and status == 1, "import met onbekende busid wordt geweigerd")

    check("plugged=False" in h.cmd("STATE"), "nog niet ingeplugd")
    check("usb=False" in h.cmd("vooraf"), "zonder verbinding: scan niet naar USB")

    u = UsbIp(h.usbip)
    time.sleep(0.1)
    check("plugged=True" in h.cmd("STATE"), "ingeplugd na import")
    check(struct.unpack(">I", u.udev[296:300])[0] == 2, "import: full speed")

    st, dev = u.control_in(0x80, 6, 0x0100, 0, 64)
    check(st == 0 and len(dev) == 18 and dev[0] == 18 and dev[1] == 1, "device descriptor")
    check(struct.unpack("<HH", dev[8:12]) == (0x1209, 0x0001) and dev[4] == 0xEF, "device descriptor: VID/PID en IAD-klasse")
    st, cfg9 = u.control_in(0x80, 6, 0x0200, 0, 9)
    total = struct.unpack("<H", cfg9[2:4])[0]
    check(st == 0 and len(cfg9) == 9 and total == 75, "config descriptor kop (totaal 75)")
    st, cfg = u.control_in(0x80, 6, 0x0200, 0, 255)
    check(st == 0 and len(cfg) == total, "volledige config descriptor")
    # descriptors doorlopen
    i, kinds, eps = 0, [], []
    while i < len(cfg):
        ln, t = cfg[i], cfg[i + 1]
        kinds.append(t)
        if t == 5:
            eps.append((cfg[i + 2], cfg[i + 3], struct.unpack("<H", cfg[i + 4:i + 6])[0]))
        i += ln
    check(i == len(cfg), "descriptorlengtes kloppen")
    check(eps == [(0x81, 3, 16), (0x02, 2, 64), (0x82, 2, 64)], "endpoints: interrupt IN, bulk OUT, bulk IN")
    check(kinds.count(0x0B) == 1 and kinds.count(4) == 2, "IAD en twee interfaces")
    st, s0 = u.control_in(0x80, 6, 0x0300, 0, 255)
    check(st == 0 and s0 == bytes([4, 3, 9, 4]), "string 0 (talen)")
    st, s2 = u.control_in(0x80, 6, 0x0302, 0x0409, 255)
    check(st == 0 and s2[2:].decode("utf-16-le") == "QRkluis Ontvanger", "productnaam")
    st, sn = u.control_in(0x80, 6, 0x0303, 0x0409, 4)
    check(st == 0 and len(sn) == 4, "kort gevraagde string wordt afgekapt")
    st, _ = u.control_in(0x80, 6, 0x0600, 0, 10)
    check(st == -32, "device qualifier: stall")
    st, _ = u.control_in(0x80, 6, 0x0F00, 0, 5)
    check(st == -32, "BOS: stall")
    st, _ = u.control_out(0x00, 9, 1, 0)
    check(st == 0, "SET_CONFIGURATION")
    st, _ = u.control_out(0x21, 0x20, 0, 0, struct.pack("<IBBB", 115200, 0, 0, 8))
    check(st == 0, "SET_LINE_CODING 115200")
    st, lc = u.control_in(0xA1, 0x21, 0, 0, 7)
    check(st == 0 and struct.unpack("<I", lc[:4])[0] == 115200, "GET_LINE_CODING")
    check("baud=115200" in h.cmd("STATE"), "baudrate doorgegeven")
    st, _ = u.control_out(0x21, 0x22, 3, 0)
    check(st == 0 and "open=True" in h.cmd("STATE"), "DTR aan: poort open")
    st, _ = u.control_in(0xC0, 0x99, 0, 0, 4)
    check(st == -32, "onbekend vendor-verzoek: stall")

    # Interrupt: eerst SERIAL_STATE, daarna wachten; afbreken met unlink
    seq = u.submit(1, True, 16); u._dir_in[seq] = True
    st, note = u.expect(seq)
    check(st == 0 and note[:2] == b"\xa1\x20" and note[8] == 3, "SERIAL_STATE met DCD en DSR")
    seq_int = u.submit(1, True, 16); u._dir_in[seq_int] = True
    useq = u.unlink(seq_int)
    cmd, rseq, status, *_ = u.recv()
    check(cmd == 4 and rseq == useq and status == -104, "unlink van wachtende interrupt: -ECONNRESET")
    useq = u.unlink(12345)
    cmd, rseq, status, *_ = u.recv()
    check(cmd == 4 and status == 0, "unlink van onbekende URB: 0")

    # Bulk OUT wordt geaccepteerd
    seq = u.submit(2, False, 5, data=b"hallo")
    st, _ = u.expect(seq)
    check(st == 0, "bulk OUT geaccepteerd")

    # Bulk IN: wacht op een scan
    seq = u.bulk_in(64)
    time.sleep(0.1)
    r = h.cmd("ABC<GS>01")
    check("usb=True" in r, "scan naar USB verstuurd")
    st, data = u.expect(seq)
    check(st == 0 and data == b"ABC\x1d01\r\n", "scan komt binnen op de COM-poort (met GS en CRLF)")

    # Lange scan over meerdere URB's
    long = "X" * 150 + "é"
    h.cmd(long)
    got = b""
    while len(got) < len(long.encode()) + 2:
        seq = u.bulk_in(64)
        st, data = u.expect(seq)
        check(st == 0 and 0 < len(data) <= 64, "deel van lange scan (%d bytes)" % len(data))
        got += data
    check(got == long.encode("utf-8") + b"\r\n", "lange scan compleet en in volgorde (UTF-8)")

    # Bulk IN afbreken (programma sluit poort)
    seq = u.bulk_in(64)
    useq = u.unlink(seq)
    cmd, rseq, status, *_ = u.recv()
    check(cmd == 4 and status == -104, "unlink van wachtende bulk IN")

    # Opnieuw importeren vervangt de oude verbinding
    u2 = UsbIp(h.usbip)
    u.s.settimeout(2)
    try:
        closed = u.s.recv(1) == b""
    except (ConnectionResetError, OSError):
        closed = True
    check(closed, "nieuwe import sluit de oude verbinding")
    u2.s.close()
    time.sleep(0.2)
    check("plugged=False" in h.cmd("STATE"), "losgekoppeld na sluiten")


# ---------------- TCP ----------------

def test_tcp(h):
    c = socket.create_connection(("127.0.0.1", h.tcp), timeout=5)
    time.sleep(0.2)
    r = h.cmd("héllo")
    check("tcp=1" in r, "TCP: één client")
    data = recv_exact(c, 7)
    check(data == "héllo\r\n".encode("cp1252"), "TCP: scan in ANSI met CRLF")
    c.close()


# ---------------- WebSocket ----------------

def ws_connect(port, origin=None):
    s = socket.create_connection(("127.0.0.1", port), timeout=5)
    key = base64.b64encode(os.urandom(16)).decode()
    req = "GET / HTTP/1.1\r\nHost: 127.0.0.1:%d\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: %s\r\nSec-WebSocket-Version: 13\r\n" % (port, key)
    if origin:
        req += "Origin: %s\r\n" % origin
    s.sendall((req + "\r\n").encode())
    head = b""
    while b"\r\n\r\n" not in head:
        c = s.recv(1)
        if not c:
            break
        head += c
    return s, key, head.decode()


def ws_frame(s):
    b0, b1 = recv_exact(s, 2)
    n = b1 & 0x7F
    if n == 126:
        n = struct.unpack(">H", recv_exact(s, 2))[0]
    elif n == 127:
        n = struct.unpack(">Q", recv_exact(s, 8))[0]
    return b0 & 0x0F, recv_exact(s, n)


def ws_send(s, op, payload):
    mask = os.urandom(4)
    body = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    s.sendall(bytes([0x80 | op, 0x80 | len(payload)]) + mask + body)


def test_ws(h):
    s, key, head = ws_connect(h.ws, "http://localhost:3000")
    accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
    check(head.startswith("HTTP/1.1 101") and accept in head, "WebSocket: handshake vanaf localhost")
    op_, hello = ws_frame(s)
    check(op_ == 1 and json.loads(hello)["type"] == "hello", "WebSocket: hello-bericht")
    ws_send(s, 0x9, b"pi")
    op_, pong = ws_frame(s)
    check(op_ == 0xA and pong == b"pi", "WebSocket: ping/pong")

    s2, _, head2 = ws_connect(h.ws, "https://evil.example")
    check(head2.startswith("HTTP/1.1 403"), "WebSocket: onbekende website geweigerd")
    s2.close()
    s3, _, head3 = ws_connect(h.ws)
    check(head3.startswith("HTTP/1.1 101"), "WebSocket: programma zonder Origin toegestaan")
    ws_frame(s3)

    long = "Z" * 300 + "\x1d€"
    r = h.cmd(long.replace("\x1d", "<GS>"))
    check("ws=2" in r, "WebSocket: twee clients")
    op_, msg = ws_frame(s)
    m = json.loads(msg)
    check(op_ == 1 and m["type"] == "scan" and m["value"] == long and m["format"] == "qr", "WebSocket: scan als JSON (met GS en €)")
    ws_frame(s3)
    ws_send(s, 0x8, b"\x03\xe8")
    op_, _ = ws_frame(s)
    check(op_ == 8, "WebSocket: sluiten")
    s.close(); s3.close()

    t = socket.create_connection(("127.0.0.1", h.ws), timeout=5)
    t.sendall(b"GET / HTTP/1.1\r\nHost: x\r\n\r\n")
    page = b""
    while True:
        c = t.recv(4096)
        if not c:
            break
        page += c
    check(page.startswith(b"HTTP/1.1 200") and b"WebSocket-test" in page, "testpagina")


if __name__ == "__main__":
    h = Harness(sys.argv[1])
    try:
        test_usbip(h)
        test_tcp(h)
        test_ws(h)
    finally:
        h.close()
    print("%d fout(en)" % failures)
    sys.exit(1 if failures else 0)
