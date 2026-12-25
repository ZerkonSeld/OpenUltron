package com.ultron.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class CustomAiTest {
    @Test
    fun localHosts() {
        for (h in listOf("localhost", "127.0.0.1", "::1", "192.168.1.50", "10.0.0.5", "172.16.0.9", "172.31.255.1", "my-pc.local"))
            assertTrue(h, CustomAi.isLocal(h))
        for (h in listOf("api.example.com", "8.8.8.8", "172.32.0.1", "192.169.1.1", "localhost.evil.com", ""))
            assertFalse(h, CustomAi.isLocal(h))
    }

    @Test
    fun endpoints() {
        assertEquals("http://127.0.0.1:20128", CustomAi.endpoint("http://127.0.0.1:20128/v1/chat/completions"))
        assertEquals("https://api.example.com", CustomAi.endpoint("https://api.example.com/v1/chat/completions"))
        // Plain http to the internet, a password in the address, and other paths: refused.
        assertNull(CustomAi.endpoint("http://api.example.com/v1/chat/completions"))
        // Android blocks cleartext to a LAN address by number; .local is allowed.
        assertNull(CustomAi.endpoint("http://192.168.1.50:11434/v1/chat/completions"))
        assertEquals("http://my-pc.local:11434", CustomAi.endpoint("http://my-pc.local:11434/v1/chat/completions"))
        assertNull(CustomAi.endpoint("https://user:pass@api.example.com/v1/chat/completions"))
        assertNull(CustomAi.endpoint("https://api.example.com/v1/models"))
        assertNull(CustomAi.endpoint("not an address"))
    }
}
