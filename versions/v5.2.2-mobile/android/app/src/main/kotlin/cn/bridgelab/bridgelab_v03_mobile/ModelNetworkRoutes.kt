package cn.bridgelab.bridgelab_v03_mobile

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.RouteInfo
import android.net.Uri
import android.os.Build
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import io.flutter.plugin.common.StandardMethodCodec
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.ProxySelector
import java.net.URI

internal class ModelNetworkRoutes(context: Context) {
    private val networks = context.getSystemService(ConnectivityManager::class.java)

    fun attach(messenger: BinaryMessenger) {
        MethodChannel(
            messenger,
            "cn.bridgelab.v03mobile/model-network",
            StandardMethodCodec.INSTANCE,
            messenger.makeBackgroundTaskQueue()
        ).setMethodCallHandler { call, result ->
            if (call.method != "routes") {
                result.notImplemented()
            } else {
                try {
                    val origin = URI(call.arguments as String)
                    require(origin.scheme == "https" && origin.host != null && origin.rawUserInfo == null &&
                        origin.rawPath == "" && origin.rawQuery == null && origin.rawFragment == null)
                    result.success(routes(origin))
                } catch (_: Exception) {
                    result.error("proxy", null, null)
                }
            }
        }
    }

    private fun routes(origin: URI): Map<String, Any> {
        val systemProxy = networks.defaultProxy
        val choices = if (systemProxy != null && systemProxy.pacFileUrl == Uri.EMPTY) {
            // Read the effective system proxy on every request. Android's static proxy
            // exclusions apply to HTTPS as well as HTTP.
            if (systemProxy.exclusionList.any { excludes(it, origin.host) }) {
                listOf(Proxy.NO_PROXY)
            } else {
                listOf(Proxy(Proxy.Type.HTTP,
                    InetSocketAddress.createUnresolved(requireNotNull(systemProxy.host), systemProxy.port)))
            }
        } else {
            // Android installs its PAC selector when the system has a PAC URL.
            ProxySelector.getDefault()?.select(origin) ?: listOf(Proxy.NO_PROXY)
        }
        val network = networks.activeNetwork
        val vpn = network != null &&
            networks.getNetworkCapabilities(network)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true
        val vpnRoutes = if (vpn) {
            networks.getLinkProperties(network)?.routes.orEmpty().map {
                mapOf("destination" to it.destination.toString(),
                    "unicast" to (Build.VERSION.SDK_INT < 33 || it.type == RouteInfo.RTN_UNICAST))
            }
        } else {
            emptyList()
        }
        return mapOf("routes" to choices.map { proxy ->
            when (proxy.type()) {
                Proxy.Type.DIRECT -> mapOf("type" to "direct")
                Proxy.Type.HTTP -> {
                    val address = proxy.address() as InetSocketAddress
                    mapOf("type" to "http", "host" to address.hostString, "port" to address.port)
                }
                Proxy.Type.SOCKS -> mapOf("type" to "unsupported")
            }
        }, "vpnRoutes" to vpnRoutes)
    }

    private fun excludes(pattern: String, host: String): Boolean {
        val parts = pattern.trim().split('*').map(Regex::escape)
        return Regex(parts.joinToString(".*"), RegexOption.IGNORE_CASE).matches(host)
    }
}
