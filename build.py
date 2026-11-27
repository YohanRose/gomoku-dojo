#!/usr/bin/env python3
"""src/ の部品を1つのHTMLにまとめる。
gomoku-dojo.html … オフラインで開く完全なHTML（ダブルクリックで起動）
dist/artifact.html … 公開用（doctype などの外枠なし）
docs/ … GitHub Pages 用（ホーム画面に追加でき、オフラインでも動く）"""
import os, sys
here = os.path.dirname(os.path.abspath(__file__))
src = lambda n: open(os.path.join(here, 'src', n), encoding='utf-8').read()
page = src('app.html').replace('/*ENGINE*/', src('engine.js')).replace('/*APP*/', src('app.js'))
head = ('<!doctype html>\n<html lang="ja">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">\n')
open(os.path.join(here, 'gomoku-dojo.html'), 'w', encoding='utf-8').write(head + page + '\n</html>\n')
out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(here, 'dist', 'artifact.html')
os.makedirs(os.path.dirname(out), exist_ok=True)
open(out, 'w', encoding='utf-8').write(page)
print('built', len(page), 'chars')

# GitHub Pages 用：マニフェストとサービスワーカーを付ける
site = os.path.join(here, 'docs')
os.makedirs(site, exist_ok=True)
pwa_head = ('<link rel="manifest" href="manifest.webmanifest">\n'
            '<meta name="theme-color" content="#2a4a7b">\n'
            '<link rel="icon" href="icon-192.png" type="image/png">\n'
            '<link rel="apple-touch-icon" href="apple-touch-icon.png">\n'
            '<meta name="apple-mobile-web-app-capable" content="yes">\n'
            '<meta name="apple-mobile-web-app-title" content="五目並べ道場">\n')
pwa_tail = ("<script>if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) "
            "{ window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js'); }); }</script>\n")
open(os.path.join(site, 'index.html'), 'w', encoding='utf-8').write(head + pwa_head + page + '\n' + pwa_tail + '</html>\n')
print('site built')
