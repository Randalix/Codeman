<!-- Kopie von legenden-quellen.md (Levelkarte Nachtrag 6, K20), sha256 der Quelle: d916d786eb6c1da6dc12fedb2d21f83221ea41225e582c1c5bac4f51d9bfaeec. Der Test liest die Quelle NICHT; eine neue Fassung der Quelle braucht einen neuen Nachtrag und eine neue Kopie. -->
# Quellen für die HTML-Legenden der Levelkarte (für Nachtrag 6)

## Letzter Lauf (431032f9 08a5592e; tools/runtrace_levelkarte.py, tool/lauf-overlay c1773d39b; fest im Code)
- Tempo 0–200 km/h, geklemmt; Stützpunkte {0 #3c78ff} {100 #ffeb3c} {200 #ff5a28}; linear je RGB-Kanal, auf int abgeschnitten.
- Spur: schwarzer Rand 16 px, darüber Tempofarbe 10 px; Sprünge > 60 m nicht verbunden.
- Crash: roter Ring #eb1e1e r 14 px, Strich 3 px, schwarzer Außenring #000000 r 16 px, Strich 7 px (zuerst).

## Choreografie (b493c749 fde5ec8e; tools/choreo_karte.py, feature/choreo-karte 4eeb93ac; später als Feld 'legende' im JSON)
- LINIE: Band 12 px schwarz, Strich 5 px; Tempo #3c78ff (0) → #ff9614 (200 km/h), linear, gedeckelt; #ffffff = Gegenspur-Abschnitt.
- BREMSSTELLE: roter Kreis #ff2828 (3 px, r 9 px) + Text '-<n> km/h' #ff5a5a (Abfall ≥ 10 km/h auf 100 m, monoton).
- ABSCHNITTE: U #4696ff Umfahren | E #3cd278 Einscheren/ferne Spur | B #ff4646 Brems-Slalom | V #c878ff Speeding |
  R #ffc83c Rhythmus-Gasse | P #ffffff gepinnt | ? #c8c8c8 unbekannt.
- AUTO: Rechteck 18x10 px in Typfarbe, schwarzer Rand, Pfeil = Fahrtrichtung, Schweif ~3 s; Text '<id> <km/h>' #ebebf0.
- GEGENVERKEHR: roter Rahmen #ff3c3c + Pfeil #ff6e6e, Text '… GEGENVERKEHR' #ff6e6e.
- OHNE GEGENVERKEHR: orange gestrichelt #ff9600, Text 'ohne Gegenverkehr <n> m' #ffaa28 (> 250 m).
- LÜCKE ohne Szene: #7d808c; #ffd728 wenn > 250 m.
- START #3ce678 / ZIEL #ffcd28; Polizei/Sperre: blaues Quadrat #3c78ff, weißer Rand + Kürzel.
- JSON (Zusage): je Auto id, abschnitt, typ, s_abs, lat, v_ms, v_kmh, dir, x, z.
