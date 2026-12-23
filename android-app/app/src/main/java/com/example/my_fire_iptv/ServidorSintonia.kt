package com.example.my_fire_iptv

import android.util.Log
import fi.iki.elonen.NanoHTTPD
import java.net.Inet4Address
import java.net.NetworkInterface
import java.security.MessageDigest
import java.security.SecureRandom

/**
 * Servidor HTTP local que substitui o serviço de pareamento do webOS.
 *
 * O usuário lê o QR Code na TV, abre esta página no celular (mesma rede Wi-Fi), preenche o nome e a
 * URL da lista e envia. O POST é repassado ao app por [aoReceberLista], que injeta o resultado no
 * WebView (`window.sintoniaReceberLista`).
 *
 * Segurança: o pareamento só é aceito enquanto a tela do QR Code está aberta, e só para quem trouxe
 * o token que está no QR Code. Fora disso, qualquer acesso recebe 403.
 *
 * @param aoReceberLista chamado (em thread do servidor) com o nome, a URL e os endereços de servidor
 *   secundários (texto separado por vírgula, pode ser vazio) já validados; devolve `true` se
 *   conseguiu entregar a lista à interface.
 * @param estadoChaves estado mascarado das chaves de API, mostrado na página do celular.
 * @param aoReceberChaves chaves já validadas (`tmdbKey`, `omdbKey`, `wyzieKey`, `osKey`); valor vazio
 *   apaga a chave. Devolve `true` se foram gravadas e entregues à interface.
 *
 * Contrato do POST em `/` (usado pela página do celular e por qualquer ferramenta de diagnóstico remoto):
 * campos de formulário `t` (token do QR Code), `nome`, `url` e, opcionalmente, `alt`.
 * Com `acao=chaves`, o POST traz as chaves de API em vez da lista.
 */
class ServidorSintonia(
    private val aoReceberLista: (nome: String, url: String, alt: String) -> Boolean,
    private val estadoChaves: () -> Map<String, String>,
    private val aoReceberChaves: (chaves: Map<String, String>) -> Boolean
) : NanoHTTPD(PORTA) {

    /** Token do pareamento em andamento; `null` quando a tela do QR Code está fechada. */
    @Volatile
    private var token: String? = null

    /** Abre um novo pareamento e devolve o token que deve ir no QR Code (invalida o anterior). */
    fun iniciarPareamento(): String {
        val bytes = ByteArray(8).also { SecureRandom().nextBytes(it) }
        val novo = bytes.joinToString("") { "%02x".format(it) }
        token = novo
        return novo
    }

    /** Encerra o pareamento: a partir daqui nenhuma requisição é aceita. */
    fun encerrarPareamento() {
        token = null
    }

    override fun serve(sessao: IHTTPSession): Response {
        return try {
            when {
                sessao.uri != "/" -> resposta(Response.Status.NOT_FOUND, paginaMensagem("Página não encontrada.", erro = true))
                sessao.method == Method.GET -> atenderFormulario(sessao)
                sessao.method == Method.POST -> atenderEnvio(sessao)
                else -> resposta(Response.Status.METHOD_NOT_ALLOWED, paginaMensagem("Método não permitido.", erro = true))
            }
        } catch (e: Exception) {
            Log.e(TAG, "Erro ao atender requisição do celular", e)
            resposta(Response.Status.INTERNAL_ERROR, paginaMensagem("Erro interno na TV. Tente de novo.", erro = true))
        }
    }

    /** GET /: devolve o formulário (somente com o token correto do QR Code). */
    private fun atenderFormulario(sessao: IHTTPSession): Response {
        val tokenRecebido = sessao.parameters["t"]?.firstOrNull()
        if (!tokenValido(tokenRecebido)) return recusarSemToken()
        if (sessao.parameters["p"]?.firstOrNull() == "chaves") {
            // A página mostra só o estado mascarado; as chaves salvas nunca voltam para o celular.
            var pagina = PAGINA_CHAVES.replace("{{TOKEN}}", tokenRecebido.orEmpty())
            estadoChaves().forEach { (nome, estado) -> pagina = pagina.replace("{{${nome}}}", escaparHtml(estado)) }
            return resposta(Response.Status.OK, pagina)
        }
        return resposta(Response.Status.OK, PAGINA_FORMULARIO.replace("{{TOKEN}}", tokenRecebido.orEmpty()))
    }

    /** POST /: valida o formulário e entrega a lista à interface web. */
    private fun atenderEnvio(sessao: IHTTPSession): Response {
        val tamanho = sessao.headers["content-length"]?.toLongOrNull() ?: 0L
        if (tamanho > LIMITE_CORPO_BYTES) {
            return resposta(Response.Status.BAD_REQUEST, paginaMensagem("Dados grandes demais.", erro = true))
        }

        // O corpo do formulário só fica disponível em `parameters` depois de parseBody.
        sessao.parseBody(HashMap())
        val campos = sessao.parameters

        if (!tokenValido(campos["t"]?.firstOrNull())) return recusarSemToken()
        if (campos["acao"]?.firstOrNull() == "chaves") return atenderChaves(campos)

        val nome = campos["nome"]?.firstOrNull().orEmpty().trim()
        val url = campos["url"]?.firstOrNull().orEmpty().trim()

        if (nome.isEmpty() || nome.length > TAMANHO_MAXIMO_NOME) {
            return resposta(Response.Status.BAD_REQUEST, paginaMensagem("Informe o nome da lista (até $TAMANHO_MAXIMO_NOME letras).", erro = true))
        }
        if (!REGEX_URL.matches(url) || url.length > TAMANHO_MAXIMO_URL) {
            return resposta(Response.Status.BAD_REQUEST, paginaMensagem("Informe uma URL válida, começando com http:// ou https://.", erro = true))
        }

        // Endereços secundários: separados por vírgula, ponto e vírgula ou espaço; cada um "host:porta" ou http(s)://...
        val alt = campos["alt"]?.firstOrNull().orEmpty().trim()
        if (alt.length > TAMANHO_MAXIMO_ALT || alt.split(Regex("[,;\\s]+")).any { it.isNotEmpty() && !REGEX_ENDERECO.matches(it) }) {
            return resposta(Response.Status.BAD_REQUEST, paginaMensagem("Endereço de servidor secundário inválido. Use endereços como http://servidor:porta, separados por vírgula.", erro = true))
        }

        // A URL e os endereços podem conter dados do provedor: nunca vão para o log.
        if (!aoReceberLista(nome, url, alt)) {
            return resposta(Response.Status.SERVICE_UNAVAILABLE, paginaMensagem("A TV ainda não está pronta. Tente de novo em instantes.", erro = true))
        }
        return resposta(Response.Status.OK, paginaMensagem("Lista \"${escaparHtml(nome)}\" enviada! Pode olhar para a TV.", erro = false))
    }

    /**
     * POST com `acao=chaves`: cada campo preenchido troca a chave; cada caixa "Apagar" marcada a remove.
     * Campo vazio e caixa desmarcada deixam a chave como está.
     */
    private fun atenderChaves(campos: Map<String, List<String>>): Response {
        val mudancas = mutableMapOf<String, String>()
        for ((nome, rotulo) in ROTULOS_CHAVES) {
            val valor = campos[nome]?.firstOrNull().orEmpty().trim()
            val apagar = campos["apagar_$nome"]?.firstOrNull() == "1"
            when {
                apagar -> mudancas[nome] = ""
                valor.isEmpty() -> Unit
                !ChavesApi.valida(valor) -> return resposta(
                    Response.Status.BAD_REQUEST,
                    paginaMensagem("Chave $rotulo inválida. Cole só a chave, sem espaços (de 4 a 200 letras, números, ponto, hífen ou sublinhado).", erro = true)
                )
                else -> mudancas[nome] = valor
            }
        }
        if (mudancas.isEmpty()) {
            return resposta(Response.Status.BAD_REQUEST, paginaMensagem("Nenhuma chave foi preenchida.", erro = true))
        }
        // Os valores nunca vão para o log.
        if (!aoReceberChaves(mudancas)) {
            return resposta(Response.Status.SERVICE_UNAVAILABLE, paginaMensagem("A TV ainda não está pronta. Tente de novo em instantes.", erro = true))
        }
        return resposta(Response.Status.OK, paginaMensagem("Chaves salvas! Pode olhar para a TV.", erro = false))
    }

    private fun recusarSemToken(): Response {
        Log.w(TAG, "Requisição recusada: pareamento fechado ou token inválido.")
        return resposta(Response.Status.FORBIDDEN, paginaMensagem("Leia o QR Code da TV de novo.", erro = true))
    }

    /** Compara o token recebido com o atual, em tempo constante. */
    private fun tokenValido(recebido: String?): Boolean {
        val atual = token ?: return false
        if (recebido == null) return false
        return MessageDigest.isEqual(atual.toByteArray(), recebido.toByteArray())
    }

    private fun resposta(status: Response.IStatus, html: String): Response =
        newFixedLengthResponse(status, "text/html; charset=utf-8", html).apply {
            addHeader("Cache-Control", "no-store")
        }

    companion object {
        private const val TAG = "Sintonia"

        /** Porta do servidor de pareamento. */
        const val PORTA = 8080

        private const val LIMITE_CORPO_BYTES = 8192L
        private const val TAMANHO_MAXIMO_NOME = 40
        private const val TAMANHO_MAXIMO_URL = 2000
        private const val TAMANHO_MAXIMO_ALT = 1500
        private val REGEX_URL = Regex("""https?://\S+""", RegexOption.IGNORE_CASE)

        /** Endereço secundário: `host`, `host:porta` ou `http(s)://host:porta[/caminho]`, sem usuário@ nem aspas. */
        private val REGEX_ENDERECO = Regex("""(https?://)?[A-Za-z0-9.\-]+(:\d{1,5})?(/[^\s"'<>]*)?""", RegexOption.IGNORE_CASE)

        /** Nome do campo de cada chave de API e o rótulo mostrado ao usuário. */
        private val ROTULOS_CHAVES = listOf("tmdbKey" to "do TMDB", "omdbKey" to "do OMDb", "wyzieKey" to "do Wyzie", "osKey" to "do OpenSubtitles")

        /**
         * Endereço IPv4 da rede local da TV (ex.: 192.168.1.10), ou `""` se não houver rede.
         * Dá preferência a endereços privados (Wi-Fi/Ethernet) e ignora loopback e link-local.
         */
        fun obterIpLocal(): String {
            return try {
                val enderecos = NetworkInterface.getNetworkInterfaces().toList()
                    .filter { it.isUp && !it.isLoopback }
                    .flatMap { it.inetAddresses.toList() }
                    .filterIsInstance<Inet4Address>()
                    .filter { !it.isLoopbackAddress && !it.isLinkLocalAddress }
                (enderecos.firstOrNull { it.isSiteLocalAddress } ?: enderecos.firstOrNull())
                    ?.hostAddress.orEmpty()
            } catch (e: Exception) {
                Log.e(TAG, "Não foi possível ler as interfaces de rede", e)
                ""
            }
        }

        /** Escapa texto do usuário antes de colocá-lo em HTML. */
        private fun escaparHtml(texto: String): String = texto
            .replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace("\"", "&quot;").replace("'", "&#39;")

        private fun paginaMensagem(mensagem: String, erro: Boolean): String {
            val cor = if (erro) "#ff453a" else "#30d158"
            return """<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sintonia</title>
<style>$ESTILO</style></head><body><h1>Sintonia</h1>
<p class="msg" role="status" style="color:$cor">$mensagem</p></body></html>"""
        }

        private const val ESTILO =
            "body{margin:0;background:#000;color:#f2f2f7;font:18px/1.4 system-ui,Arial,sans-serif;padding:24px 16px;max-width:560px;margin:auto}" +
                "h1{font-size:28px;margin:0 0 8px}p{color:#aeaeb2;margin:0 0 20px}.msg{font-weight:700;font-size:20px}" +
                "label{display:block;margin:16px 0 6px;font-weight:600}" +
                "input{width:100%;box-sizing:border-box;padding:14px;border-radius:12px;border:1px solid #3a3a40;background:#16161b;color:#fff;font-size:16px}" +
                "button{width:100%;margin-top:24px;padding:16px;border:0;border-radius:14px;background:#0a84ff;color:#fff;font-size:18px;font-weight:700}" +
                ".estado{font-weight:400;color:#30d158;font-size:15px}.apagar{font-weight:400;font-size:15px;margin-top:6px}.apagar input{width:auto;margin-right:8px}" +
                "a{color:#0a84ff}"

        /** Página do formulário. `{{TOKEN}}` é trocado pelo token do QR Code. */
        private val PAGINA_FORMULARIO = """<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sintonia</title>
<style>$ESTILO</style></head><body>
<h1>Sintonia</h1>
<p>Dê um nome à lista e cole o link que o provedor enviou.</p>
<form method="post" action="/">
<input type="hidden" name="t" value="{{TOKEN}}">
<label for="nome">Nome da Lista</label>
<input id="nome" name="nome" type="text" required maxlength="40" autocomplete="off">
<label for="url">URL da Lista</label>
<input id="url" name="url" type="url" required inputmode="url" autocomplete="off" autocapitalize="off" placeholder="http://...">
<label for="alt">Endereços de servidor secundários (opcional)</label>
<input id="alt" name="alt" type="text" inputmode="url" autocomplete="off" autocapitalize="off" maxlength="1500" placeholder="http://reserva1:8080, http://reserva2:8080">
<p style="margin:6px 0 0;font-size:14px">Separe por vírgula. A TV tenta nesta ordem se o servidor principal falhar.</p>
<button type="submit">Enviar para a TV</button>
</form>
<p style="margin-top:28px"><a href="/?t={{TOKEN}}&amp;p=chaves">Cadastrar chaves de API (TMDB, OMDb, legendas)</a></p>
</body></html>"""

        /** Página das chaves de API. `{{TOKEN}}` e `{{tmdbKey}}` etc. (estado mascarado) são trocados ao servir. */
        private val PAGINA_CHAVES = """<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sintonia</title>
<style>$ESTILO</style></head><body>
<h1>Chaves de API</h1>
<p>Cole cada chave e toque em Salvar. Campo vazio mantém a chave que já está na TV.</p>
<form method="post" action="/" autocomplete="off">
<input type="hidden" name="t" value="{{TOKEN}}">
<input type="hidden" name="acao" value="chaves">
${ROTULOS_CHAVES.joinToString("\n") { (nome, rotulo) ->
            val titulo = rotulo.removePrefix("do ").removePrefix("da ")
            """<label for="$nome">$titulo <span class="estado">{{$nome}}</span></label>
<input id="$nome" name="$nome" type="password" maxlength="200" autocomplete="off" autocapitalize="off" spellcheck="false">
<label class="apagar"><input type="checkbox" name="apagar_$nome" value="1">Apagar a chave $rotulo</label>"""
        }}
<button type="submit">Salvar na TV</button>
</form>
<p style="margin-top:28px"><a href="/?t={{TOKEN}}">Adicionar uma lista</a></p>
</body></html>"""
    }
}
