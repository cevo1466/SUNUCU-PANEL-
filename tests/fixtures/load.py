#!/usr/bin/env python3
"""load.py <ip> <eşzamanlı> <saniye> <ad> <host> <yol> [çerez dosyası] [başlık: değer]

Tek uca sürekli istek gönderir; JSON basar: istek, hata, saniyedeki istek, p50/p95/en uzun (ms).
Yalnız standart kütüphane; bağlantılar tarayıcıdaki gibi açık tutulur."""
import http.client
import json
import sys
import threading
import time

ip, workers, seconds, name, host, path = sys.argv[1], int(sys.argv[2]), float(sys.argv[3]), *sys.argv[4:7]
headers = {"Host": host}
if len(sys.argv) > 7:
    cookies = []
    for line in open(sys.argv[7]):
        parts = line.removeprefix("#HttpOnly_").rstrip("\n").split("\t")
        if len(parts) == 7:
            cookies.append(f"{parts[5]}={parts[6]}")
    headers["Cookie"] = "; ".join(cookies)
times, errors, lock = [], [], threading.Lock()
end = time.monotonic() + seconds


def work():
    own, bad, conn = [], [], None
    while time.monotonic() < end:
        begin = time.monotonic()
        try:
            conn = conn or http.client.HTTPConnection(ip, 80, timeout=20)
            conn.request("GET", path, headers=headers)
            reply = conn.getresponse()
            reply.read()
            if reply.status != 200:
                bad.append(str(reply.status))
            if reply.will_close:
                conn.close()
                conn = None
        except Exception as error:  # noqa: BLE001
            bad.append(type(error).__name__)
            conn = None
        own.append((time.monotonic() - begin) * 1000)
    with lock:
        times.extend(own)
        errors.extend(bad)


threads = [threading.Thread(target=work) for _ in range(workers)]
for thread in threads:
    thread.start()
for thread in threads:
    thread.join()
times.sort()
at = lambda share: round(times[min(len(times) - 1, int(len(times) * share))], 1)  # noqa: E731
print(json.dumps({"ad": name, "istek": len(times), "hata": len(errors), "ornek": sorted(set(errors))[:5],
                  "sn": round(len(times) / seconds), "p50": at(0.5), "p95": at(0.95), "max": round(times[-1], 1)}))
