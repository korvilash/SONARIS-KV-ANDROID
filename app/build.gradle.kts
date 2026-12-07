import java.util.Properties

plugins {
    id("com.android.application")
}

// La clave de firma vive fuera del repositorio.
val signingFile = file(
    System.getenv("SONARIS_KEYSTORE_PROPERTIES")
        ?: "${System.getProperty("user.home")}/.android/sonaris-kv/keystore.properties"
)
val signing = Properties().apply { if (signingFile.exists()) signingFile.inputStream().use { load(it) } }

android {
    namespace = "com.sonaris.kv"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.sonaris.kv"
        // Solo Android 16 o posterior.
        minSdk = 36
        targetSdk = 36
        versionCode = 3
        versionName = "1.2.0-prueba"
    }

    signingConfigs {
        if (signing.isNotEmpty()) create("release") {
            storeFile = file(signing.getProperty("storeFile"))
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            signingConfig = signingConfigs.findByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // La interfaz de web/ se empaqueta tal cual como assets.
    sourceSets["main"].assets.directories.add("../web")
}

dependencies {
    implementation("androidx.core:core:1.19.1")
    implementation("androidx.media3:media3-exoplayer:1.11.1")
    implementation("androidx.media3:media3-session:1.11.1")
}
