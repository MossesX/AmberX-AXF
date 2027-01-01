plugins { id("axf.android.library") }

description = "AmberX AXF bundled assets — ships framework/assets/** in the APK and loads them from AssetManager"

dependencies {
    api(project(":axf-kernel"))
}

// Copy the shared framework assets (the same 39 JSON files the web demo uses) into this module's APK
// assets at build time, so the Android port can never drift from the web port.
val sharedAssets = layout.projectDirectory.dir("../../assets")
// Port-specific asset types (ui-kit, …) live beside the Android port and are merged on top.
val androidAssets = layout.projectDirectory.dir("../assets")
val bundledAssets = layout.projectDirectory.dir("src/main/assets/axf/assets")
// Asset types only the AmberX shell draws (framework/schemas/asset-types.amberx.json) are not this port's: their
// folders stay out of the APK, the way shared-assets.mjs keeps them out of the old apps' bake.
val shellOnlyTypes: List<String> =
    ((groovy.json.JsonSlurper().parse(layout.projectDirectory.file("../../schemas/asset-types.amberx.json").asFile) as Map<*, *>)["types"] as? Map<*, *>)
        ?.keys?.map { "$it/**" }.orEmpty()

val copyAxfAssets by tasks.registering(Copy::class) {
    description = "Copies framework/assets/** into src/main/assets/axf/assets"
    group = "axf"
    from(sharedAssets) { include("**/*.json"); exclude(shellOnlyTypes) }
    from(androidAssets) { include("**/*.json") }
    duplicatesStrategy = DuplicatesStrategy.INCLUDE
    into(bundledAssets)
}

tasks.named("preBuild") { dependsOn(copyAxfAssets) }
