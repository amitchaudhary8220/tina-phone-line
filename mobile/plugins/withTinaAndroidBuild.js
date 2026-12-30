// Android build settings Tina needs, as a config plugin so `expo prebuild` keeps them (they were hand edits in
// android/, and a prebuild dropped them):
//   - only the llama.cpp builds this phone class can use (all 7 variants: ~7 GB of build files, a ~60 MB bigger .apk)
//   - longer download timeouts and retries (a slow connection timed the first build out)
const fs = require("fs");
const path = require("path");
const { withGradleProperties, withDangerousMod } = require("expo/config-plugins");

const PROPERTIES = {
  "systemProp.org.gradle.internal.http.connectionTimeout": "180000",
  "systemProp.org.gradle.internal.http.socketTimeout": "180000",
  "systemProp.org.gradle.internal.repository.max.retries": "8",
  "systemProp.org.gradle.internal.repository.initial.backoff": "2000",
  rnllamaVariants: "rnllama,rnllama_v8,rnllama_v8_2_dotprod,rnllama_v8_2_dotprod_i8mm",
  "android.packagingOptions.excludes":
    "**/librnllama_v8_2.so,**/librnllama_v8_2_i8mm.so,**/librnllama_v8_2_dotprod_i8mm_hexagon_opencl.so",
};

module.exports = function withTinaAndroidBuild(config) {
  config = withGradleProperties(config, (c) => {
    for (const [key, value] of Object.entries(PROPERTIES)) {
      c.modResults = c.modResults.filter((item) => !(item.type === "property" && item.key === key));
      c.modResults.push({ type: "property", key, value });
    }
    return c;
  });
  return withDangerousMod(config, ["android", (c) => {
    const file = path.join(c.modRequest.platformProjectRoot, "gradle", "wrapper", "gradle-wrapper.properties");
    if (fs.existsSync(file)) {
      fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/networkTimeout=\d+/, "networkTimeout=180000"));
    }
    return c;
  }]);
};
