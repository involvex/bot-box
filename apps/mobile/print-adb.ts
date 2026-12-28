/** Print phone install steps. Agents never run adb. */
const apk =
  process.env.CARGO_TARGET_DIR != null && process.env.CARGO_TARGET_DIR.length > 0
    ? `${process.env.CARGO_TARGET_DIR.replace(/\\/g, "/")}/android/app/arm64-v8a/app-arm64-v8a.apk`
    : "target/android/app/arm64-v8a/app-arm64-v8a.apk";

console.log("");
console.log("Start the worker, pairing UI, and runner on this PC first.");
console.log("Then run these on the phone connection yourself:");
console.log("  adb reverse tcp:8787 tcp:8787");
console.log("  adb reverse tcp:8788 tcp:8788");
console.log(`  adb install -r "${apk}"`);
console.log("  adb shell am start -n dev.botbox.app/dev.rune.RuneActivity");
