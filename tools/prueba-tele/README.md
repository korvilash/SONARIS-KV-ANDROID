# Prueba: ¿puede el móvil hablar con la tele?

Comprueba la conexión Smart View antes de construir «enviar a la tele». No envía música.

- `tv/`: app de Tizen 8.0+ (2024) independiente, «Sonaris Prueba». `node empaquetar.js SALIDA.wgt`.
- Móvil: Ajustes → «Tele (prueba)» (`web/js/tv-link.js`, `TvFinder.kt`).
- `smartview-simulado.js`: imita el puerto 8001 de una tele en el PC.

Probado solo con la tele simulada. Falta el resultado en un televisor real.
