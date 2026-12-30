"""Restore the four public Maven artifacts. Refuse unexpected bytes."""
from pathlib import Path
import hashlib
import urllib.request

vendor = Path(__file__).resolve().parents[1] / "android-live" / "vendor"
packages = {
    "zxing-core-3.5.4.jar": ("com/google/zxing/core/3.5.4/core-3.5.4.jar",
        "71de5d89341b5fcf5dd89da7f44e84d825d0e084cdf3ec77c9abe26b0f0ceb13"),
    "Java-WebSocket-1.6.0.jar": ("org/java-websocket/Java-WebSocket/1.6.0/Java-WebSocket-1.6.0.jar",
        "eae29213e4f16515639c28957200f011b3967fffcada1962cf0255d24919c22f"),
    "slf4j-api-2.0.13.jar": ("org/slf4j/slf4j-api/2.0.13/slf4j-api-2.0.13.jar",
        "e7c2a48e8515ba1f49fa637d57b4e2f590b3f5bd97407ac699c3aa5efb1204a9"),
    "slf4j-nop-2.0.13.jar": ("org/slf4j/slf4j-nop/2.0.13/slf4j-nop-2.0.13.jar",
        "8962a107b4a8bdf80b6c17e470cd3614ad3329643833ff5cf0c60c7dce9deaac"),
}
if __name__ == "__main__":
    for name, (path, expected) in packages.items():
        target = vendor / name
        if target.exists():
            data = target.read_bytes()
        else:
            with urllib.request.urlopen("https://repo.maven.apache.org/maven2/" + path, timeout=45) as f:
                data = f.read(2**21)
        if hashlib.sha256(data).hexdigest() != expected:
            raise SystemExit("Checksum mismatch: " + name)
        if not target.exists():
            with target.open("xb") as out:
                out.write(data)
        print("OK", name)
