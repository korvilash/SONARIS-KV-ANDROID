plugins {
    // Android Gradle Plugin 9 incluye la compilación de Kotlin.
    id("com.android.application") version "9.5.3" apply false
}

// Permite compilar fuera de carpetas sincronizadas (OneDrive bloquea ficheros).
System.getenv("SONARIS_BUILD_DIR")?.let { base ->
    allprojects { layout.buildDirectory.set(file("$base/${project.name}")) }
}
