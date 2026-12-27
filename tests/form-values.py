#!/usr/bin/env python3
"""Sayfadaki formu tarayıcı gibi doldurur: standart girdi HTML, çıktı curl --data gövdesi.

Kullanım: form-values.py ad=değer ... < sayfa.html
"""
import sys
from html.parser import HTMLParser
from urllib.parse import urlencode


class Form(HTMLParser):
    def __init__(self):
        super().__init__()
        self.values = {}

    def handle_starttag(self, tag, attrs):
        field = dict(attrs)
        if tag != "input" or not field.get("name"):
            return
        if field.get("type") in ("checkbox", "radio") and "checked" not in field:
            return
        self.values[field["name"]] = field.get("value") or ("on" if field.get("type") == "checkbox" else "")


form = Form()
form.feed(sys.stdin.read())
form.values.update(item.split("=", 1) for item in sys.argv[1:])
# Satır sonu eklenmez: son alanın değerine karışır.
print(urlencode(form.values), end="")
