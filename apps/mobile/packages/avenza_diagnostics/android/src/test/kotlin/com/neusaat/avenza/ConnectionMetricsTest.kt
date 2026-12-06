package com.neusaat.avenza

import java.net.*
import javax.net.ssl.SSLHandshakeException
import org.junit.Assert.*
import org.junit.Test

class ConnectionMetricsTest {
    @Test fun typedFailuresAndStatuses() {
        assertEquals("dnsFailure",ConnectionMetrics.failure(UnknownHostException("private"),"connect"))
        assertEquals("tlsFailure",ConnectionMetrics.failure(SSLHandshakeException("private"),"connect"))
        assertEquals("connectTimeout",ConnectionMetrics.failure(SocketTimeoutException(),"connect"))
        assertEquals("sendTimeout",ConnectionMetrics.failure(SocketTimeoutException(),"send"))
        assertEquals("receiveTimeout",ConnectionMetrics.failure(SocketTimeoutException(),"receive"))
        assertEquals("connectionFailure",ConnectionMetrics.failure(ConnectException(),"connect"))
        assertEquals("transportUnknown",ConnectionMetrics.failure(IllegalStateException(),"receive"))
        for((status,key) in listOf(200 to "httpSuccess",401 to "httpAuth",403 to "httpAuth",429 to "httpRateLimited",422 to "httpClientError",500 to "httpServerError")) {
            val values=ConnectionMetrics.request(1500,status,null,false)
            assertEquals(1.0,values[key]!!,0.0);assertEquals(1.0,values["httpCount"]!!,0.0)
        }
        val values=ConnectionMetrics.request(30000,null,"receiveTimeout",true)
        assertEquals(1.0,values["transportFailure"]!!,0.0)
        assertEquals(1.0,values["httpRetry"]!!,0.0)
        assertNull(values["httpSuccess"])
    }
    @Test fun deliveryUsesOnlyAcknowledgedObservedTimestamps() {
        val now=2000000000L
        val values=ConnectionMetrics.delivery(listOf(now-1000,now-100000,0,now+1),now)
        assertEquals(2.0,values["evidenceDeliveryCount"]!!,0.0)
        assertEquals(100000.0,values["evidenceDeliveryMaxMs"]!!,0.0)
        assertEquals(2.0,values["evidenceDelayUnavailable"]!!,0.0)
        assertTrue(ConnectionMetrics.delivery(emptyList(),now).isEmpty())
    }
}
