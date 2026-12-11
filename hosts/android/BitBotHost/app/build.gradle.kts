plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
}

android {
  namespace = "com.bitbot.host"
  compileSdk = 34
  defaultConfig {
    applicationId = "com.bitbot.host"
    minSdk = 26
    targetSdk = 34
    versionCode = 6
    versionName = "0.2.1"
  }
  // Store signing scaffold: release keystore via env (still open until secrets present).
  // BITBOT_ANDROID_STORE_FILE / STORE_PASSWORD / KEY_ALIAS / KEY_PASSWORD
  val storeFilePath = System.getenv("BITBOT_ANDROID_STORE_FILE")
  signingConfigs {
    create("release") {
      if (!storeFilePath.isNullOrBlank()) {
        storeFile = file(storeFilePath)
        storePassword = System.getenv("BITBOT_ANDROID_STORE_PASSWORD") ?: ""
        keyAlias = System.getenv("BITBOT_ANDROID_KEY_ALIAS") ?: "bitbot"
        keyPassword = System.getenv("BITBOT_ANDROID_KEY_PASSWORD") ?: ""
      }
    }
  }
  // 国内安卓渠道包 flavors（P4）— APK id 后缀；签名仍需 BITBOT_ANDROID_STORE_*。
  flavorDimensions += "store"
  productFlavors {
    create("universal") {
      dimension = "store"
    }
    create("huawei") {
      dimension = "store"
      applicationIdSuffix = ".huawei"
      resValue("string", "bitbot_store_channel", "huawei")
    }
    create("xiaomi") {
      dimension = "store"
      applicationIdSuffix = ".xiaomi"
      resValue("string", "bitbot_store_channel", "xiaomi")
    }
    create("honor") {
      dimension = "store"
      applicationIdSuffix = ".honor"
      resValue("string", "bitbot_store_channel", "honor")
    }
    create("oppo") {
      dimension = "store"
      applicationIdSuffix = ".oppo"
      resValue("string", "bitbot_store_channel", "oppo")
    }
    create("vivo") {
      dimension = "store"
      applicationIdSuffix = ".vivo"
      resValue("string", "bitbot_store_channel", "vivo")
    }
  }
  buildTypes {
    getByName("release") {
      signingConfig =
        if (!storeFilePath.isNullOrBlank()) signingConfigs.getByName("release")
        else signingConfigs.getByName("debug")
      isMinifyEnabled = false
    }
    getByName("debug") {
      applicationIdSuffix = ".debug"
    }
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
  kotlinOptions {
    jvmTarget = "17"
  }
  buildFeatures {
    compose = true
  }
  composeOptions {
    kotlinCompilerExtensionVersion = "1.5.14"
  }
  // 线路解析（assistantText / failureText / SendToUser 投递条）是纯 JSON 逻辑，
  // 放 JVM 单测里跑：不需要 emulator，也不需要真机就能红绿。
  // UI 重构同样要能被验证 —— 本环境无 KVM，起不了 emulator，所以用 Robolectric
  // 在 JVM 上真渲染 Compose 语义树：结构、状态、空屏文案能在提交前被跑红/跑绿。
  // 它不截图、不验像素，因此不能替代真机视觉验收（残留里如实写着）。
  testOptions {
    unitTests.isIncludeAndroidResources = true
  }
}

dependencies {
  val composeBom = platform("androidx.compose:compose-bom:2024.06.00")
  implementation(composeBom)
  implementation("androidx.core:core-ktx:1.13.1")
  implementation("androidx.activity:activity-compose:1.9.0")
  implementation("androidx.compose.ui:ui")
  implementation("androidx.compose.material3:material3")
  implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.8.1")
  // A2-3 端侧 ed25519 签名：minSdk 26 时 java.security 还没有 Ed25519（API 33 才有），
  // 而服务端验的正是 ed25519（hosts/shared/device_keys.js）。这一条依赖就是「账号=设备」
  // 在手机上的落地前提；包体因此变大约 4–5 MB，代价登记在 §8.64 残留里。
  implementation("org.bouncycastle:bcprov-jdk18on:1.77")
  // 扫码配对：ZXing Android Embedded（Apache-2.0）自带全屏取景 + 解码，
  // 不依赖 Google Play Services —— 国内没有 GMS 的机器也能扫。
  // 只加这一颗，不整包引入 Happy；扫码结果由 PairLink 自己解析。
  implementation("com.journeyapps:zxing-android-embedded:4.3.0")
  testImplementation("junit:junit:4.13.2")
  // android.jar 里的 org.json 在 JVM 单测中是「未 mock 即抛」的空壳，必须给真实现。
  testImplementation("org.json:json:20240303")
  testImplementation("org.robolectric:robolectric:4.12.2")
  // 真 HTTP 假桌面：手写 ServerSocket 在 CI 上出现过偶发不响应（同一套件本地绿），
  // 用 MockWebServer 替掉，测的仍是「端上真的发出了那条请求」。
  testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
  testImplementation("androidx.compose.ui:ui-test-junit4")
  testImplementation("androidx.test:core:1.5.0")
  debugImplementation("androidx.compose.ui:ui-test-manifest")
}
