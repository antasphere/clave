package com.clave.android.ui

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
    fun aFileOfTheMacIsCopiedNotOpened() {
        assertEquals(LinkTarget.Copy("src/Parser.kt"), linkTarget("src/Parser.kt"))
        assertEquals(LinkTarget.Copy("/Users/ada/code/clave/README.md"), linkTarget("/Users/ada/code/clave/README.md"))
        assertEquals(LinkTarget.Copy("file:///sdcard/secret.txt"), linkTarget("file:///sdcard/secret.txt"))
        assertEquals(LinkTarget.Copy("#section"), linkTarget("#section"))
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
