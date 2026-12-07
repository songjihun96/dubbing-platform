"""OpenCV ArUco 사전을 JS 모듈로 내보냄 (ios-app/js/aruco-dict.js)."""
import sys
import cv2

name = sys.argv[1] if len(sys.argv) > 1 else "DICT_5X5_100"
out = sys.argv[2] if len(sys.argv) > 2 else "ios-app/js/aruco-dict.js"
d = cv2.aruco.getPredefinedDictionary(getattr(cv2.aruco, name))
n = d.markerSize
codes = []
for i in range(d.bytesList.shape[0]):
    bits = cv2.aruco.Dictionary.getBitsFromByteList(d.bytesList[i:i + 1], n)
    codes.append(int("".join(str(int(b)) for b in bits.reshape(-1)), 2))
with open(out, "w") as f:
    f.write(f"// 자동 생성: tools/gen_aruco_dict_js.py ({name}) - OpenCV ArUco 와 동일 비트\n")
    f.write(f"export const DICT = {{ name: '{name}', size: {n}, maxCorrection: {d.maxCorrectionBits},\n")
    f.write("  codes: [" + ",".join(str(c) for c in codes) + "] };\n")
print(name, n, len(codes), "maxCorrection", d.maxCorrectionBits)
