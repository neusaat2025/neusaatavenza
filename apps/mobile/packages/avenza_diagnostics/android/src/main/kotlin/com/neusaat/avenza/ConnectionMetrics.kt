package com.neusaat.avenza

import java.net.*
import javax.net.ssl.SSLException

/** Pure, bounded classifications. Never serializes exception text. */
object ConnectionMetrics {
    fun failure(error: Throwable, phase: String): String = when(error) {
        is UnknownHostException -> "dnsFailure"
        is SSLException -> "tlsFailure"
        is SocketTimeoutException -> when(phase) {
            "connect" -> "connectTimeout"
            "send" -> "sendTimeout"
            "receive" -> "receiveTimeout"
            else -> "transportUnknown"
        }
        is ConnectException, is NoRouteToHostException, is SocketException -> "connectionFailure"
        else -> "transportUnknown"
    }
    fun request(ms: Long, status: Int?, failure: String?, retry: Boolean): Map<String,Double> {
        val values=mutableMapOf("httpCount" to 1.0,"connectionMeasured" to 1.0,
            "httpMs" to ms.toDouble(),"httpExecutionMs" to ms.toDouble(),"executionCount" to 1.0)
        val bin=when {ms<250 -> "Lt250";ms<1000 -> "Lt1000";ms<5000 -> "Lt5000";else -> "Ge5000"}
        values["http$bin"]=1.0;values["execution$bin"]=1.0
        if(retry) values["httpRetry"]=1.0
        if(ms>=1000) values["httpSlow"]=1.0
        values["authClassificationMeasured"]=1.0
        if(status==401) values["httpUnauthorized"]=1.0
        if(status==403) values["httpForbidden"]=1.0
        if(status!=null) {
            values[when {status<400 -> "httpSuccess";status==401 || status==403 -> "httpAuth";status==429 -> "httpRateLimited";status>=500 -> "httpServerError";else -> "httpClientError"}]=1.0
            if(status>=400) values["httpError"]=1.0
            if(status<400 && ms>=1000) values["httpSlowSuccess"]=1.0
        } else {
            values["httpError"]=1.0;values["transportFailure"]=1.0;values[failure ?: "transportUnknown"]=1.0
        }
        return values
    }
    fun delivery(saved: List<Long>, now: Long): Map<String,Double> {
        val values=mutableMapOf<String,Double>()
        for(at in saved) {
            val delay=now-at
            if(at<=0 || delay<0 || delay>366*86400000L) {
                values["evidenceDelayUnavailable"]=(values["evidenceDelayUnavailable"] ?: 0.0)+1;continue
            }
            values["evidenceDelivery20mMeasured"]=(values["evidenceDelivery20mMeasured"] ?: 0.0)+1
            values["evidenceDeliveryWithin20m"]=(values["evidenceDeliveryWithin20m"] ?: 0.0)+(if(delay<=1200000) 1.0 else 0.0)
            values["evidenceDeliveryCount"]=(values["evidenceDeliveryCount"] ?: 0.0)+1
            values["evidenceDeliveryMs"]=(values["evidenceDeliveryMs"] ?: 0.0)+delay
            values["evidenceDeliveryMaxMs"]=maxOf(values["evidenceDeliveryMaxMs"] ?: 0.0,delay.toDouble())
            val bin=when {delay<60000 -> "Lt1m";delay<900000 -> "Lt15m";delay<21600000 -> "Lt6h";else -> "Ge6h"}
            values["evidenceDelivery$bin"]=(values["evidenceDelivery$bin"] ?: 0.0)+1
        }
        return values
    }
}
