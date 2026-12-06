package cn.bridgelab.bridgelab_v03_mobile

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.io.DataInputStream
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class ModelCredentialVault(context: Context) {
    private val file = AtomicFile(File(context.noBackupFilesDir, "model-config.v1"))
    private val testedFile = AtomicFile(File(context.noBackupFilesDir, "model-tested.v1"))
    private val alias = "bridgelab-model-config-v1"
    private val ivLength = 12
    private val maxPlaintext = 8192
    private val maxTestedPlaintext = 144_000
    private val aad = "BridgeLab model config v1".toByteArray(Charsets.UTF_8)
    private val testedAad = "BridgeLab tested models v1".toByteArray(Charsets.UTF_8)

    fun attach(messenger: BinaryMessenger) {
        val queue = messenger.makeBackgroundTaskQueue()
        MethodChannel(
            messenger,
            "cn.bridgelab.v03mobile/model-vault",
            io.flutter.plugin.common.StandardMethodCodec.INSTANCE,
            queue
        ).setMethodCallHandler { call, result ->
            try {
                when (call.method) {
                    "load" -> result.success(load())
                    "save" -> {
                        save(call.arguments as String)
                        result.success(null)
                    }
                    "loadTested" -> {
                        val prefix = bindingPrefix(call.arguments as String)
                        val stored = load(testedFile, testedAad, maxTestedPlaintext)
                        result.success(stored?.takeIf { it.startsWith(prefix) }?.removePrefix(prefix))
                    }
                    "saveTested" -> {
                        val binding = call.argument<String>("binding") ?: error("Missing binding")
                        val models = call.argument<String>("models") ?: error("Missing models")
                        save(bindingPrefix(binding) + models, testedFile, testedAad, maxTestedPlaintext)
                        result.success(null)
                    }
                    "clearTested" -> {
                        testedFile.delete()
                        result.success(null)
                    }
                    "clear" -> {
                        val keyStore = keyStore()
                        if (keyStore.containsAlias(alias)) keyStore.deleteEntry(alias)
                        file.delete()
                        testedFile.delete()
                        result.success(null)
                    }
                    else -> result.notImplemented()
                }
            } catch (_: Exception) {
                result.error("vault", "Model credential storage unavailable.", null)
            }
        }
    }

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun bindingPrefix(binding: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(binding.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(digest, Base64.NO_WRAP) + "\n"
    }

    private fun load(source: AtomicFile = file, context: ByteArray = aad, limit: Int = maxPlaintext): String? {
        val stored = try {
            source.openRead().use { stream ->
                val size = stream.channel.size()
                require(size in (ivLength + 16).toLong()..(limit + ivLength + 16).toLong())
                ByteArray(size.toInt()).also { DataInputStream(stream).readFully(it) }
            }
        } catch (_: java.io.FileNotFoundException) {
            return null
        }
        require(stored.size in (ivLength + 16)..(limit + ivLength + 16))
        val key = keyStore().getKey(alias, null) as? SecretKey ?: return null
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, stored.copyOfRange(0, ivLength)))
        cipher.updateAAD(context)
        return cipher.doFinal(stored, ivLength, stored.size - ivLength).toString(Charsets.UTF_8)
    }

    private fun save(value: String, destination: AtomicFile = file, context: ByteArray = aad, limit: Int = maxPlaintext) {
        val plain = value.toByteArray(Charsets.UTF_8)
        require(plain.size <= limit)
        val key = keyStore().getKey(alias, null) as? SecretKey
            ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
                init(
                    KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setRandomizedEncryptionRequired(true)
                        .setKeySize(256)
                        .build()
                )
                generateKey()
            }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(context)
        require(cipher.iv.size == ivLength)
        val encrypted = cipher.iv + cipher.doFinal(plain)
        val target = destination.startWrite()
        try {
            target.write(encrypted)
            destination.finishWrite(target)
        } catch (failure: Exception) {
            destination.failWrite(target)
            throw failure
        }
    }
}
