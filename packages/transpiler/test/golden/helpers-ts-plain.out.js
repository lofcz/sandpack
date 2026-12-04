"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.swap = void 0;
exports.clamp = clamp;
function clamp(value, min, max) {
	return Math.min(Math.max(value, min), max);
}
const swap = ([a, b]) => [b, a];
exports.swap = swap;

//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6W10sInNvdXJjZXMiOlsiL2FwcC9zcmMvaGVscGVycy50cyJdLCJzb3VyY2VzQ29udGVudCI6WyJleHBvcnQgdHlwZSBQYWlyPFQ+ID0gcmVhZG9ubHkgW1QsIFRdO1xuXG5leHBvcnQgZnVuY3Rpb24gY2xhbXAodmFsdWU6IG51bWJlciwgbWluOiBudW1iZXIsIG1heDogbnVtYmVyKTogbnVtYmVyIHtcbiAgcmV0dXJuIE1hdGgubWluKE1hdGgubWF4KHZhbHVlLCBtaW4pLCBtYXgpO1xufVxuXG5leHBvcnQgY29uc3Qgc3dhcCA9IDxULD4oW2EsIGJdOiBQYWlyPFQ+KTogUGFpcjxUPiA9PiBbYiwgYV07XG4iXSwibWFwcGluZ3MiOiI7Ozs7QUFFTyxTQUFTLE1BQU0sT0FBZSxLQUFhLEtBQXFCO0NBQ3JFLE9BQU8sS0FBSyxJQUFJLEtBQUssSUFBSSxPQUFPLEdBQUcsR0FBRyxHQUFHO0FBQzNDO0FBRU8sTUFBTSxRQUFZLENBQUMsR0FBRyxPQUF5QixDQUFDLEdBQUcsQ0FBQyJ9