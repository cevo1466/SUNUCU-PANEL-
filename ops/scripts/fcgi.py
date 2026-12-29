#!/usr/bin/env python3
"""ops/scripts/fcgi.py <soket> <SCRIPT_NAME> [SCRIPT_FILENAME] [SORGU]

PHP-FPM havuzuna doğrudan tek bir istek yollar ve gövdeyi yazar. Nginx'ten bağımsız
olduğu için "havuz mu, Nginx ayarı mı bozuk?" sorusunu ayırır.
"""
import socket
import struct
import sys


def request(path: str, name: str, filename: str = "", query: str = "", timeout: float = 10) -> str:
    params = {"SCRIPT_NAME": name, "SCRIPT_FILENAME": filename or name, "REQUEST_METHOD": "GET", "QUERY_STRING": query,
              "SERVER_PROTOCOL": "HTTP/1.1", "GATEWAY_INTERFACE": "CGI/1.1", "REQUEST_URI": name,
              "REMOTE_ADDR": "127.0.0.1", "SERVER_NAME": "localhost"}

    def size(n: int) -> bytes:
        return bytes([n]) if n < 128 else struct.pack(">I", n | 0x80000000)

    def record(kind: int, data: bytes) -> bytes:
        return struct.pack(">BBHHBx", 1, kind, 1, len(data), 0) + data

    body = b"".join(size(len(k)) + size(len(v.encode())) + k.encode() + v.encode() for k, v in params.items())
    with socket.socket(socket.AF_UNIX) as sock:
        sock.settimeout(timeout)
        sock.connect(path)
        sock.sendall(record(1, struct.pack(">HB5x", 1, 0)) + record(4, body) + record(4, b"") + record(5, b""))
        stream, out = sock.makefile("rb"), b""
        while len(head := stream.read(8)) == 8:
            _, kind, _, length, padding, _ = struct.unpack(">BBHHBB", head)
            data = stream.read(length)
            stream.read(padding)
            if kind == 6:
                out += data
            elif kind == 3:
                break
    return out.partition(b"\r\n\r\n")[2].decode("utf-8", "replace")


if __name__ == "__main__":
    try:
        print(request(*sys.argv[1:5]))
    except (OSError, TypeError) as error:
        print(f"HATA: PHP havuzu yanıt vermedi: {error}", file=sys.stderr)
        sys.exit(1)
