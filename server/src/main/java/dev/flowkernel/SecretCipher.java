package dev.flowkernel;

import java.nio.charset.StandardCharsets;
import java.security.*;
import java.util.HexFormat;

import javax.crypto.Cipher;
import javax.crypto.spec.*;

final class SecretCipher {
    private final SecretKeySpec key;
    private final SecureRandom random = new SecureRandom();

    SecretCipher(String hex) {
        if (!hex.isEmpty() && !hex.matches("[0-9a-fA-F]{64}"))
            throw new IllegalStateException("Expected a 32-byte hex master key");
        key = hex.isEmpty() ? null : new SecretKeySpec(HexFormat.of().parseHex(hex), "AES");
    }

    boolean available() {
        return key != null;
    }

    byte[] nonce() {
        byte[] nonce = new byte[12];
        random.nextBytes(nonce);
        return nonce;
    }

    byte[] crypt(int mode, String binding, byte[] nonce, byte[] input) {
        try {
            var cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(mode, key, new GCMParameterSpec(128, nonce));
            cipher.updateAAD(binding.getBytes(StandardCharsets.UTF_8));
            return cipher.doFinal(input);
        } catch (GeneralSecurityException e) {
            throw new IllegalArgumentException("Project secret unavailable");
        }
    }
}
