plugins {
    alias(libs.plugins.android.application)
}

/*
 * Código de versão do APK (versionCode). A atualização automática do app só instala um APK de código MAIOR que o
 * instalado, então ele precisa crescer a cada compilação, seja na CI (GitHub Actions) ou aqui no computador.
 * Por isso vem do relógio: minutos desde 01/01/2026 (+1000). A CI pode fixar o valor com APK_VERSION_CODE.
 */
abstract class CodigoDaVersao : ValueSource<Int, ValueSourceParameters.None> {
    override fun obtain(): Int = (1000 + (System.currentTimeMillis() / 1000 - 1_767_225_600L) / 60).toInt()
}
val codigoDaVersao: Int = providers.environmentVariable("APK_VERSION_CODE").map { it.toInt() }
    .orElse(providers.of(CodigoDaVersao::class.java) {}).get()

android {
    namespace = "com.example.my_fire_iptv"
    compileSdk {
        version = release(37)
    }

    defaultConfig {
        applicationId = "com.example.my_fire_iptv"
        minSdk = 24
        targetSdk = 37
        versionCode = codigoDaVersao
        versionName = "1.0.$codigoDaVersao"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    buildTypes {
        release {
            optimization {
                enable = true
                packageScope = setOf("androidx.**", "kotlin.**", "kotlinx.**")
            }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
}

dependencies {
    implementation(libs.androidx.activity.ktx)
    implementation(libs.androidx.appcompat)
    implementation(libs.androidx.constraintlayout)
    implementation(libs.androidx.core.ktx)
    implementation(libs.material)
    // WorkManager: atualização da interface web em segundo plano (OTA)
    implementation(libs.androidx.work.runtime)
    testImplementation(libs.junit)
    androidTestImplementation(libs.androidx.espresso.core)
    androidTestImplementation(libs.androidx.junit)
    // Dependências do Media3 (ExoPlayer) para vídeo e HLS (M3U8)
    implementation("androidx.media3:media3-exoplayer:1.2.1")
    implementation("androidx.media3:media3-ui:1.2.1")
    implementation("androidx.media3:media3-exoplayer-hls:1.2.1")
    // Dependência do NanoHTTPD para o servidor local (QR Code)
    implementation("org.nanohttpd:nanohttpd:2.3.1")
}