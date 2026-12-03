// The axf.android.application convention plugin sets JDK 17, compileSdk/targetSdk 35, minSdk 26, Compose and
// the standard Compose/AndroidX dependency set.
plugins {
    id("axf.android.application")
    {{gen.appPlugins}}
}

android {
    namespace = "{{package}}"
    defaultConfig {
        applicationId = "{{package}}"
        // The build service sets AXF_BUILD_NUMBER so each new build installs over the last one.
        versionCode = System.getenv("AXF_BUILD_NUMBER")?.toIntOrNull() ?: {{versionCode}}
        versionName = "{{versionName}}"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // Deep-link scheme used by axf-nav: axf://{{appId}}/<route>
        manifestPlaceholders["axfAppId"] = "{{appId}}"
    }
}

// AmberX build rule: no project is compiled without a validated project.manifest.json (project-manifest@1).
// The check needs Node 22 and the framework CLI; it is skipped when the framework folder has no CLI.
val axfFrameworkDir: File = rootDir.resolve(System.getenv("AXF_FRAMEWORK_DIR") ?: providers.gradleProperty("axf.frameworkDir").get())
val axfProjectCli: File = axfFrameworkDir.resolve("cli/project.mjs")
if (axfProjectCli.isFile) {
    val axfCheckProject = tasks.register<Exec>("axfCheckProject") {
        group = "verification"
        description = "Validates project.manifest.json against the AmberX project rules"
        workingDir = rootDir
        commandLine("node", axfProjectCli.absolutePath, "validate", rootDir.absolutePath)
    }
    tasks.matching { it.name == "preBuild" }.configureEach { dependsOn(axfCheckProject) }
}

val axf = libs.versions.axf.get()
dependencies {
    // AmberX AXF framework modules.
    {{gen.frameworkDependencies}}
    // Libraries added by the picked features.
    {{gen.dependencies}}
}
