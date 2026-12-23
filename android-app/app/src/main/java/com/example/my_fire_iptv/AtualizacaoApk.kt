package com.example.my_fire_iptv

import android.app.Activity
import android.app.PendingIntent
import android.content.ActivityNotFoundException
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import android.widget.Toast
import androidx.core.content.pm.PackageInfoCompat
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Atualização do próprio APK (a interface web tem o seu OTA à parte, em [AtualizacaoInterfaceWorker]).
 *
 * Fluxo:
 *  1. o [AtualizacaoInterfaceWorker] chama [verificarEBaixar] a cada verificação: lê `apk.json` no GitHub Pages
 *     (publicado pela workflow junto da interface) e compara o `versionCode` publicado com o instalado;
 *  2. se há versão mais nova **e nenhum vídeo está tocando**, baixa o APK para o cache, confere tamanho, SHA-256 e se
 *     o arquivo é mesmo deste app (pacote e versionCode), e avisa a [MainActivity] por [aoFicarPronto];
 *  3. a tela oferece "Atualizar agora / Depois"; ao aceitar, [instalar] entrega o APK ao instalador do sistema
 *     (PackageInstaller). O Android só aceita o APK se estiver assinado com a MESMA chave do instalado, então um
 *     arquivo adulterado ou de outro autor nunca é instalado, e os dados do app são mantidos.
 *
 * O Fire OS pede a confirmação da instalação (OK no controle) e, na primeira vez em cada aparelho, a permissão
 * "Instalar apps desconhecidos" para o Sintonia.
 */
object AtualizacaoApk {
    private const val TAG = "Sintonia"

    const val ESTADO_ATUALIZADO = "ATUALIZADO"
    const val ESTADO_PRONTO = "PRONTO"
    const val ESTADO_ADIADO = "ADIADO"
    const val ESTADO_SEM_PUBLICACAO = "SEM_PUBLICACAO"

    private const val DIR_APK = "apk"
    private const val NOME_APK = "sintonia-novo.apk"
    private const val MAX_BYTES_APK = 120L * 1024 * 1024
    private const val MAX_BYTES_JSON = 64 * 1024
    private const val TEMPO_CONEXAO_MS = 15_000
    private const val TEMPO_LEITURA_MS = 60_000
    private val REGEX_ARQUIVO = Regex("[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}\\.apk")

    /** Um APK novo, já baixado e conferido, esperando o usuário aceitar. */
    class ApkPronto(val arquivo: File, val versionCode: Long, val versionName: String)

    /** Chamado (em qualquer thread) quando um APK novo termina de ser baixado. A tela o usa para oferecer a instalação. */
    @Volatile
    var aoFicarPronto: (() -> Unit)? = null

    /** Resultado de [instalar]. */
    enum class Instalacao { INICIADA, SEM_PERMISSAO, SEM_TELA_DE_PERMISSAO, SEM_APK, ERRO }

    private fun pasta(contexto: Context) = File(contexto.cacheDir, DIR_APK)

    /** `versionCode` do APK que está instalado agora. */
    fun versionCodeInstalado(contexto: Context): Long = try {
        PackageInfoCompat.getLongVersionCode(contexto.packageManager.getPackageInfo(contexto.packageName, 0))
    } catch (e: Exception) {
        Log.w(TAG, "Não foi possível ler a versão instalada do app", e)
        0L
    }

    // ------------------------------------------------------------------------------------------
    // Verificação e download (roda no Worker, fora da thread principal)
    // ------------------------------------------------------------------------------------------

    /** @return um dos `ESTADO_*`. Lança [IOException] em erro de rede ou de conferência. */
    fun verificarEBaixar(contexto: Context): String {
        limparSeJaInstalado(contexto)

        val json = try {
            JSONObject(lerTexto("${AtualizacaoInterfaceWorker.URL_BASE}apk.json?t=${System.currentTimeMillis()}"))
        } catch (e: IOException) {
            // 404 = a workflow ainda não publicou nenhum APK; não é erro.
            if (e.message?.startsWith("HTTP 404") == true) return ESTADO_SEM_PUBLICACAO
            throw e
        }
        val remota = json.getLong("versionCode")
        val nome = json.getString("versionName")
        val arquivoRemoto = json.getString("arquivo")
        val tamanho = json.getLong("tamanho")
        val sha256 = json.getString("sha256").lowercase()

        if (remota <= versionCodeInstalado(contexto)) return ESTADO_ATUALIZADO
        if (apkPronto(contexto)?.versionCode == remota) {
            aoFicarPronto?.invoke()
            return ESTADO_PRONTO
        }
        if (EstadoReproducao.reproduzindo) return ESTADO_ADIADO // nunca baixa 10 MB no meio de um filme

        if (!REGEX_ARQUIVO.matches(arquivoRemoto)) throw IOException("Nome de APK recusado na publicação: $arquivoRemoto")
        if (tamanho <= 0 || tamanho > MAX_BYTES_APK) throw IOException("Tamanho de APK inválido: $tamanho")

        val dir = pasta(contexto)
        dir.deleteRecursively()
        if (!dir.mkdirs()) throw IOException("Não foi possível criar a pasta do APK")
        val temporario = File(dir, "$NOME_APK.parte")
        val destino = File(dir, NOME_APK)
        try {
            baixar("${AtualizacaoInterfaceWorker.URL_BASE}$arquivoRemoto?v=$remota", temporario, tamanho, sha256)
            conferirPacote(contexto, temporario, remota)
            if (!temporario.renameTo(destino)) throw IOException("Não foi possível guardar o APK baixado")
        } catch (e: Exception) {
            dir.deleteRecursively()
            throw e
        }
        Log.i(TAG, "APK $nome (código $remota) baixado e conferido; aguardando o usuário.")
        contexto.getSharedPreferences("apk_ota", Context.MODE_PRIVATE).edit()
            .putLong("codigo", remota).putString("nome", nome).apply()
        aoFicarPronto?.invoke()
        return ESTADO_PRONTO
    }

    /** O arquivo baixado precisa ser deste app e ter o versionCode anunciado; senão nem é oferecido. */
    private fun conferirPacote(contexto: Context, arquivo: File, esperado: Long) {
        @Suppress("DEPRECATION")
        val info = contexto.packageManager.getPackageArchiveInfo(arquivo.absolutePath, 0)
            ?: throw IOException("O arquivo baixado não é um APK válido")
        if (info.packageName != contexto.packageName) throw IOException("O APK baixado é de outro aplicativo: ${info.packageName}")
        val codigo = PackageInfoCompat.getLongVersionCode(info)
        if (codigo != esperado) throw IOException("O APK baixado tem versão $codigo, mas a publicação anuncia $esperado")
    }

    /** Há um APK novo baixado e ainda mais novo que o instalado? Descarta restos de versões já instaladas. */
    fun apkPronto(contexto: Context): ApkPronto? {
        val arquivo = File(pasta(contexto), NOME_APK)
        if (!arquivo.isFile) return null
        val prefs = contexto.getSharedPreferences("apk_ota", Context.MODE_PRIVATE)
        val codigo = prefs.getLong("codigo", 0L)
        if (codigo <= versionCodeInstalado(contexto)) { limparSeJaInstalado(contexto); return null }
        return ApkPronto(arquivo, codigo, prefs.getString("nome", "").orEmpty().ifEmpty { codigo.toString() })
    }

    /** Depois de instalar o APK novo o arquivo baixado não serve mais. */
    fun limparSeJaInstalado(contexto: Context) {
        val dir = pasta(contexto)
        if (!dir.exists()) return
        val codigo = contexto.getSharedPreferences("apk_ota", Context.MODE_PRIVATE).getLong("codigo", 0L)
        if (codigo <= versionCodeInstalado(contexto)) dir.deleteRecursively()
    }

    // ------------------------------------------------------------------------------------------
    // Instalação (roda na tela, com o app aberto)
    // ------------------------------------------------------------------------------------------

    /** Entrega o APK baixado ao instalador do sistema. O resultado chega ao [ResultadoInstalacaoReceiver]. */
    fun instalar(atividade: Activity): Instalacao {
        val pronto = apkPronto(atividade) ?: return Instalacao.SEM_APK
        val gerenciador = atividade.packageManager

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !gerenciador.canRequestPackageInstalls()) {
            return try {
                atividade.startActivity(
                    Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${atividade.packageName}"))
                )
                Instalacao.SEM_PERMISSAO
            } catch (e: ActivityNotFoundException) {
                Log.w(TAG, "Esta TV não tem a tela de 'Instalar apps desconhecidos'", e)
                Instalacao.SEM_TELA_DE_PERMISSAO
            }
        }

        return try {
            val instalador = gerenciador.packageInstaller
            val parametros = PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL).apply {
                setAppPackageName(atividade.packageName)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_NOT_REQUIRED)
                }
            }
            val id = instalador.createSession(parametros)
            instalador.openSession(id).use { sessao ->
                pronto.arquivo.inputStream().use { entrada ->
                    sessao.openWrite("sintonia", 0, pronto.arquivo.length()).use { saida ->
                        entrada.copyTo(saida)
                        sessao.fsync(saida)
                    }
                }
                val intencao = Intent(atividade, ResultadoInstalacaoReceiver::class.java).setPackage(atividade.packageName)
                // o instalador preenche extras na intenção: ela precisa ser mutável (a partir do Android 12)
                val flags = PendingIntent.FLAG_UPDATE_CURRENT or
                    (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0)
                sessao.commit(PendingIntent.getBroadcast(atividade, id, intencao, flags).intentSender)
            }
            Instalacao.INICIADA
        } catch (e: Exception) {
            Log.e(TAG, "Falha ao iniciar a instalação do APK", e)
            Instalacao.ERRO
        }
    }

    // ------------------------------------------------------------------------------------------
    // Rede (só HTTPS; cópia enxuta do que o Worker da interface faz)
    // ------------------------------------------------------------------------------------------

    private fun abrir(endereco: String): HttpURLConnection {
        if (!endereco.startsWith("https://")) throw IOException("Endereço sem HTTPS recusado: $endereco")
        val conexao = URL(endereco).openConnection() as HttpURLConnection
        conexao.connectTimeout = TEMPO_CONEXAO_MS
        conexao.readTimeout = TEMPO_LEITURA_MS
        conexao.useCaches = false
        conexao.setRequestProperty("Cache-Control", "no-cache")
        conexao.setRequestProperty("User-Agent", "Sintonia-OTA/1.0")
        val codigo = conexao.responseCode
        if (codigo != HttpURLConnection.HTTP_OK) {
            conexao.disconnect()
            throw IOException("HTTP $codigo em $endereco")
        }
        return conexao
    }

    private fun lerTexto(endereco: String): String {
        val conexao = abrir(endereco)
        try {
            conexao.inputStream.use { entrada ->
                val saida = java.io.ByteArrayOutputStream()
                val buffer = ByteArray(4096)
                while (true) {
                    val n = entrada.read(buffer)
                    if (n < 0) break
                    if (saida.size() + n > MAX_BYTES_JSON) throw IOException("Resposta maior que o limite de $MAX_BYTES_JSON bytes")
                    saida.write(buffer, 0, n)
                }
                return String(saida.toByteArray(), Charsets.UTF_8)
            }
        } finally {
            conexao.disconnect()
        }
    }

    private fun baixar(endereco: String, destino: File, tamanho: Long, sha256Esperado: String) {
        val resumo = MessageDigest.getInstance("SHA-256")
        val conexao = abrir(endereco)
        try {
            var lidos = 0L
            conexao.inputStream.use { entrada ->
                FileOutputStream(destino).use { saida ->
                    val buffer = ByteArray(32 * 1024)
                    while (true) {
                        val n = entrada.read(buffer)
                        if (n < 0) break
                        lidos += n
                        if (lidos > tamanho) throw IOException("O APK é maior que o declarado")
                        resumo.update(buffer, 0, n)
                        saida.write(buffer, 0, n)
                    }
                }
            }
            if (lidos != tamanho) throw IOException("APK incompleto: $lidos de $tamanho bytes")
            val sha256 = resumo.digest().joinToString("") { "%02x".format(it) }
            if (sha256 != sha256Esperado) throw IOException("APK corrompido (SHA-256 diferente)")
        } finally {
            conexao.disconnect()
        }
    }
}

/**
 * Recebe do instalador do sistema o andamento da instalação do APK novo. Quando o Android precisa da confirmação do
 * usuário, abre a tela dele; em caso de falha, avisa com um texto curto (o detalhe vai para o log).
 */
class ResultadoInstalacaoReceiver : BroadcastReceiver() {
    override fun onReceive(contexto: Context, intencao: Intent) {
        val status = intencao.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)
        val mensagem = intencao.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE).orEmpty()
        when (status) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                @Suppress("DEPRECATION")
                val confirmacao = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    intencao.getParcelableExtra(Intent.EXTRA_INTENT, Intent::class.java)
                } else {
                    intencao.getParcelableExtra(Intent.EXTRA_INTENT)
                }
                if (confirmacao != null) {
                    confirmacao.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    try {
                        contexto.startActivity(confirmacao)
                    } catch (e: Exception) {
                        Log.e("Sintonia", "Não foi possível abrir a confirmação de instalação", e)
                    }
                }
            }
            PackageInstaller.STATUS_SUCCESS -> Log.i("Sintonia", "APK novo instalado.")
            else -> {
                Log.e("Sintonia", "A instalação do APK falhou (status $status): $mensagem")
                val texto = if (status == PackageInstaller.STATUS_FAILURE_ABORTED) {
                    "Atualização cancelada."
                } else {
                    "Não foi possível instalar a atualização do app."
                }
                Toast.makeText(contexto, texto, Toast.LENGTH_LONG).show()
            }
        }
    }
}
