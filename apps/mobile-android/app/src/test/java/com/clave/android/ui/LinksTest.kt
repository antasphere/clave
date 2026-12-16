package com.clave.android.ui

import com.clave.core.chat.FileLink
import com.clave.core.chat.PathTarget
import com.clave.core.chat.resolveFile
import org.junit.Assert.assertEquals
import org.junit.Test

class LinksTest {
    @Test
    fun aWebPageAndAMailAddressOpen() {
        assertEquals(LinkTarget.Open("https://clave.app/changelog"), linkTarget("https://clave.app/changelog"))
        assertEquals(LinkTarget.Open("http://127.0.0.1:8080/x?y=1"), linkTarget(" http://127.0.0.1:8080/x?y=1 "))
        assertEquals(LinkTarget.Open("mailto:ada@example.com"), linkTarget("mailto:ada@example.com"))
    }

    @Test
    fun aSchemeInCapitalsIsOpenedInLowerCase() {
        // An app's filter matches the scheme as written: "HTTPS://" resolves to nothing.
        assertEquals(LinkTarget.Open("https://Clave.app/Changelog?Q=1"), linkTarget("HTTPS://Clave.app/Changelog?Q=1"))
        assertEquals(LinkTarget.Open("http://clave.app"), linkTarget("Http://clave.app"))
        assertEquals(LinkTarget.Open("mailto:Ada@Example.com"), linkTarget("MAILTO:Ada@Example.com"))
    }

    @Test
    fun aFileOfTheMacOpensOnTheFileScreenNeverInAnotherApp() {
        assertEquals(LinkTarget.File(PathTarget("src/Parser.kt")), linkTarget("src/Parser.kt"))
        assertEquals(LinkTarget.File(PathTarget("src/Parser.kt", 42)), linkTarget("src/Parser.kt:42"))
        assertEquals(LinkTarget.File(PathTarget("/Users/ada/code/clave/README.md")), linkTarget("/Users/ada/code/clave/README.md"))
        // A file URL names a file of the machine, read through its server: never the phone's own file.
        assertEquals(LinkTarget.File(PathTarget("/sdcard/secret.txt")), linkTarget("file:///sdcard/secret.txt"))
        assertEquals(LinkTarget.Copy("#section"), linkTarget("#section"))
        assertEquals(LinkTarget.Copy("~/notes.md"), linkTarget("~/notes.md"))
    }

    @Test
    fun aFileIsReadFromTheFolderItWasNamedIn() {
        val target = (linkTarget("docs/plan.md#L3") as LinkTarget.File).target
        assertEquals(FileLink("/Users/ada/code/clave", "docs/plan.md", "docs/plan.md", 3, inside = true), resolveFile(target, "/Users/ada/code/clave"))
        // A link inside a file reads from that file's folder.
        val inside = FileLink("/Users/ada/code/clave", "docs/plan.md", "docs/plan.md")
        assertEquals("/Users/ada/code/clave/docs", folderOf(inside))
        assertEquals("/Users/ada/code/clave/docs/plan.md", absolutePath(inside))
        assertEquals("/etc/hosts", absolutePath(FileLink("/etc", "/etc/hosts", "/etc/hosts")))
    }

    @Test
    fun noOtherSchemeIsEverHandedToTheSystem() {
        for (url in listOf(
            "intent://scan/#Intent;scheme=zxing;package=com.example;end",
            "content://com.clave.app.android.files/x",
            "tel:+3225550100",
            "sms:+3225550100",
            "javascript:alert(1)",
            "clave-android://chat/m/s",
            "market://details?id=com.example",
        )) {
            assertEquals(LinkTarget.Copy(url), linkTarget(url))
        }
        // A web scheme with no host, or a mail scheme with no address, opens nothing.
        assertEquals(LinkTarget.Copy("https:"), linkTarget("https:"))
        assertEquals(LinkTarget.Copy("http:///path"), linkTarget("http:///path"))
        assertEquals(LinkTarget.Copy("https:evil"), linkTarget("https:evil"))
        assertEquals(LinkTarget.Copy("mailto:"), linkTarget("mailto:"))
    }
}
