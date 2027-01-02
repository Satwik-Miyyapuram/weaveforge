// `java.net.URI` needs its own import: a Gradle Kotlin DSL script has no implicit
// `java.*`, so the fully-qualified `java.net.URI(appUrl)` does not resolve and the
// build fails at *configuration* with `Unresolved reference: net` — before any
// Kotlin is compiled, which is how it went unnoticed until the module was built on
// a JDK the Android plugin accepts.
import java.net.URI

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

/**
 * What the web view loads. `WEAVEFORGE_URL` at build time overrides the
 * deployed app, so a debug build can point at a laptop on the same network
 * (`WEAVEFORGE_URL=http://192.168.1.10:3000 ./gradlew assembleDebug`) — the
 * same variable the desktop shell reads.
 */
val appUrl: String = System.getenv("WEAVEFORGE_URL")?.takeIf { it.isNotBlank() }
    ?: "https://app.weaveforge.org/"

/**
 * The host and scheme of [appUrl], parsed leniently.
 *
 * Not `URI` for the host: a Gradle configuration must not throw on a URL a user
 * typed, and `URI("http://192.168.1.10:3000")` is fine but `URI("192.168.1.10")`
 * — which someone will pass — is a relative URI whose `host` is null. Parse the
 * parts and fall back rather than failing the whole build on a malformed dev URL.
 */
val appUri: URI? = runCatching { URI(appUrl) }.getOrNull()
val rawAppHost: String = appUri?.host?.takeIf { it.isNotBlank() } ?: "app.weaveforge.org"
val safeHostPattern = Regex("^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*|\\[[0-9A-Fa-f:.]+\\])$")
require(safeHostPattern.matches(rawAppHost)) {
    "Invalid WEAVEFORGE_URL host: $rawAppHost"
}
val appHost: String = rawAppHost
val appIsCleartext: Boolean = (appUri?.scheme ?: "https").lowercase() == "http"

val defaultAuthHost = "htrwmhtcvatvmijhjdid.supabase.co"
val rawAuthHost: String = System.getenv("WEAVEFORGE_AUTH_HOST")?.trim()?.takeIf { it.isNotEmpty() }
    ?: defaultAuthHost
require(safeHostPattern.matches(rawAuthHost)) {
    "Invalid WEAVEFORGE_AUTH_HOST host: $rawAuthHost"
}
val authHost: String = rawAuthHost

fun javaStringLiteral(value: String): String {
    val escaped = buildString(value.length + 4) {
        for (ch in value) {
            when (ch) {
                '\\' -> append("\\\\")
                '"' -> append("\\\"")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                else -> append(ch)
            }
        }
    }
    return "\"$escaped\""
}

/**
 * Top-level hosts the WebView may navigate to (and expose the ink bridge on).
 *
 * The bridge is a capability granted to a *WebView*, not to an origin: a
 * `@JavascriptInterface` object is visible to every document that loads in it,
 * and Android's own lint calls untrusted content in a WebView with a JS
 * interface the most common WebView vulnerability. Keep this top-level list
 * narrow to exact first-party and OAuth origins; sub-resource origins (CDN,
 * fonts, avatars, R2 storage) live in [appAllowedResourceHosts] below.
 */
val appAllowedHosts: String = buildList {
    add("app.weaveforge.org")
    add("api.weaveforge.org")
    add("weaveforge.org")
    add("accounts.google.com")
    // Exact pinned auth host (defaults to WeaveForge's Supabase Auth project;
    // self-hosters can override via WEAVEFORGE_AUTH_HOST without wildcarding *.supabase.co).
    if (!contains(authHost)) add(authHost)
    // A development URL names its own host, and it is the only other one the
    // shell may ever load.
    if (appHost.isNotBlank() && !contains(appHost)) add(appHost)
}.joinToString(",")

/**
 * First-party hosts permitted for the deadlines widget feed URL. Never includes
 * third-party OAuth or auth hosts.
 */
val appWidgetAllowedHosts: String = buildList {
    add("app.weaveforge.org")
    add("api.weaveforge.org")
    add("weaveforge.org")
    if (appHost.isNotBlank() && !contains(appHost)) add(appHost)
}.joinToString(",")

/**
 * Hosts the WebView may fetch sub-resources (API, R2 blobs, fonts, OAuth
 * scripts/avatars) from without granting them top-level document navigation.
 */
val appAllowedResourceHosts: String = buildList {
    addAll(appAllowedHosts.split(","))
    add("cloudflarestorage.com")
    add("fonts.googleapis.com")
    add("fonts.gstatic.com")
    add("ssl.gstatic.com")
    add("gstatic.com")
    add("apis.google.com")
    add("googleusercontent.com")
    // Literature discovery, enrichment, watchlist, OA PDFs, and integrations.
    add("api.openalex.org")
    add("api.semanticscholar.org")
    add("api.crossref.org")
    add("export.arxiv.org")
    add("arxiv.org")
    add("api.unpaywall.org")
    add("api.biorxiv.org")
    add("www.ebi.ac.uk")
    add("doaj.org")
    add("zenodo.org")
    add("api.archives-ouvertes.fr")
    add("doi.org")
    add("openreview.net")
    add("api.zotero.org")
    add("api.github.com")
    add("raw.githubusercontent.com")
    add("gitlab.com")
    add("huggingface.co")
    add("cdn-lfs.huggingface.co")
    add("cdn-lfs-us-1.huggingface.co")
    add("cdn-lfs-eu-1.huggingface.co")
}.distinct().joinToString(",")

/**
 * A scoped cleartext policy, generated rather than global.
 *
 * `android:usesCleartextTraffic` is one boolean for the whole application: set
 * for a `http://` development URL it permits plaintext HTTP to *every* host, so
 * a sideloaded debug APK — the workflow the README recommends — would send
 * session cookies in the clear to any host a redirect or a captive portal names.
 * The scoped tool is a network security configuration naming the development
 * host, and the Gradle side already has that host in hand.
 */
val generatedRes = layout.buildDirectory.dir("generated/networkSecurity/res")
val generateNetworkSecurityConfig by tasks.registering {
    val outDir = generatedRes
    val host = appHost
    val cleartext = appIsCleartext
    val httpsHosts = appAllowedHosts
    inputs.property("host", host)
    inputs.property("cleartext", cleartext.toString())
    inputs.property("httpsHosts", httpsHosts)
    outputs.dir(outDir)
    doLast {
        val xmlDir = outDir.get().asFile.resolve("xml")
        xmlDir.mkdirs()
        // XML 1.0 forbids `--` inside comments (e.g. punycode IDN `xn--...` hosts).
        val safeHostsComment = httpsHosts.replace("--", "- -")
        // Only the named development host is exempted, and only in a build that
        // asked for plaintext. Everything else is offline in the clear.
        val domainConfig = if (cleartext) {
            """
              <domain-config cleartextTrafficPermitted="true">
                <domain includeSubdomains="false">$host</domain>
              </domain-config>
            """.trimIndent()
        } else {
            ""
        }
        xmlDir.resolve("network_security_config.xml").writeText(
            """
            <?xml version="1.0" encoding="utf-8"?>
            <!--
              Generated by apps/android/app/build.gradle.kts. Do not edit by hand.

              The base config forbids cleartext everywhere; a development host is
              exempted by name, and only when the build URL was http. The
              application-wide android:usesCleartextTraffic flag this replaces
              could not express "this host only".

              Hosts the shell may load: $safeHostsComment
            -->
            <network-security-config>
              <base-config cleartextTrafficPermitted="false">
                <trust-anchors>
                  <certificates src="system" />
                </trust-anchors>
              </base-config>
            $domainConfig
            </network-security-config>
            """.trimIndent() + "\n",
        )
    }
}

android {
    namespace = "org.weaveforge.ink"
    compileSdk = 35

    defaultConfig {
        applicationId = "org.weaveforge.ink"
        minSdk = 29
        targetSdk = 35
        versionCode = 26
        versionName = "1.1.2"
        buildConfigField("String", "APP_URL", javaStringLiteral(appUrl))
        // Comma-separated. The navigation policy reads this; nothing in the page
        // can add to it.
        buildConfigField("String", "ALLOWED_HOSTS", javaStringLiteral(appAllowedHosts))
        buildConfigField("String", "ALLOWED_RESOURCE_HOSTS", javaStringLiteral(appAllowedResourceHosts))
        buildConfigField("String", "WIDGET_ALLOWED_HOSTS", javaStringLiteral(appWidgetAllowedHosts))
        // Google's web OAuth client (public). The account picker asks for an ID
        // token for this audience, which is the one the auth server accepts.
        buildConfigField(
            "String",
            "GOOGLE_WEB_CLIENT_ID",
            "\"400432666296-so09t7r3qdoja9d23dk9dcndooe2beq6.apps.googleusercontent.com\"",
        )
    }

    /**
     * The release signing identity, from the environment.
     *
     * This shell is not a developer-only artifact: it is the only way to get the
     * stylus overlay, because a Trusted Web Activity runs in Chrome Custom Tabs and
     * allows no native view on top. So it needs a real release path, and a release
     * APK with no `signingConfig` is not a deliverable — `assembleRelease` produces
     * something that cannot be installed over the debug build.
     *
     * Read from the environment rather than committed, matching how `WEAVEFORGE_URL`
     * is already read by this file: a keystore is an identity, and identities do not
     * belong in a repository. The TWA's release workflow reads its keystore from CI
     * secrets; the same four names are used here so one set of secrets covers both.
     *
     * Absent the variables the release variant is simply unsigned, which is what a
     * local `-Release` build without secrets should be — a build, not a release.
     */
    signingConfigs {
        create("release") {
            val store = System.getenv("ANDROID_KEYSTORE_FILE")
            if (!store.isNullOrBlank() && file(store).exists()) {
                storeFile = file(store)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildFeatures {
        buildConfig = true
    }

    sourceSets["main"].res.srcDir(generatedRes)
    tasks.named("preBuild") { dependsOn(generateNetworkSecurityConfig) }

    androidResources {
        // Windows drops `desktop.ini` into folders it has customised; the
        // resource merger refuses any file it does not understand.
        ignoreAssetsPattern = "!.svn:!.git:!.ds_store:!*.scc:.*:<dir>_*:!CVS:!thumbs.db:!picasa.ini:!desktop.ini:!*~"
    }

    testOptions {
        unitTests {
            // `InkGestureRouter` is deliberately free of Android types — it reads a
            // flat `GestureEvent`, not a `MotionEvent` — so its rules are a plain JVM
            // test with no emulator and no Robolectric. That matters because the
            // gesture rules are the part of this module that is hardest to debug on a
            // device and the part that has already been wrong once.
            isIncludeAndroidResources = false
            isReturnDefaultValues = true
        }
    }

    buildTypes {
        release {
            val hasSigning = System.getenv("ANDROID_KEYSTORE_FILE")
                ?.let { file(it).exists() } == true
            if (hasSigning) signingConfig = signingConfigs.getByName("release")
            // Leading `is` is AGP's Kotlin DSL accessor for the boolean setter; the
            // bare names resolve only from Java.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("androidx.credentials:credentials:1.3.0")
    implementation("androidx.credentials:credentials-play-services-auth:1.3.0")
    implementation("com.google.android.libraries.identity.googleid:googleid:1.1.1")
    // CanvasFrontBufferedRenderer: the wet stroke written straight to the scanout buffer.
    implementation("androidx.graphics:graphics-core:1.0.3")

    // The gesture rules, as a JVM test. See `InkGestureRouterTest`.
    testImplementation("junit:junit:4.13.2")
    // `org.json` is part of Android, but a JVM unit test sees only stubs of it.
    testImplementation("org.json:json:20240303")
}
