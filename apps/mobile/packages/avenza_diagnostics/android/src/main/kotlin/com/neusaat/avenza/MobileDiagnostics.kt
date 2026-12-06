package com.neusaat.avenza

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import io.flutter.plugin.common.BinaryMessenger
import io.flutter.plugin.common.MethodChannel
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.Executors

/** Process singleton. No timers, location subscription, network or wake locks. */
object MobileDiagnostics {
    private val executor = Executors.newSingleThreadExecutor()
    private var owner = ""
    private var timezone = "Asia/Kolkata"
    private var enabled = false
    private var current: JSONObject? = null
    private var dirty=false
    private var lastFlush = 0L
    private var lastSample = 0L
    private var lastCpu = 0L
    private var lastObservation = 0L
    private var foreground = false
    private var tracking = false
    private var stationary = false
    private var lastNetwork = "unknown"
    private var lastNetworkAt = 0L
    private var transportFailedAt = 0L
    private val nativeAttempts = object: LinkedHashMap<String,Boolean>(128,0.75f,true) {
        override fun removeEldestEntry(eldest:MutableMap.MutableEntry<String,Boolean>?):Boolean = size>128
    }
    private var db: SQLiteDatabase? = null
    private var context: Context? = null
    private fun database(): SQLiteDatabase {
        db?.let { if (it.isOpen) return it }
        val helper = object: SQLiteOpenHelper(context!!, "mobile_diagnostics.db", null, 1) {
            override fun onConfigure(db: SQLiteDatabase) { db.execSQL("PRAGMA page_size=4096"); db.rawQuery("PRAGMA max_page_count=512",null).use { it.moveToFirst() }; db.rawQuery("PRAGMA journal_size_limit=65536",null).use { it.moveToFirst() } }
            override fun onCreate(db: SQLiteDatabase) { db.execSQL("CREATE TABLE buckets (id TEXT PRIMARY KEY, owner TEXT NOT NULL, at INTEGER NOT NULL, revision INTEGER NOT NULL, ack INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL)") }
            override fun onUpgrade(db: SQLiteDatabase, old: Int, new: Int) = Unit
        }
        return helper.writableDatabase.also { db=it }
    }
    private fun prefs() = context!!.getSharedPreferences("mobile_diagnostics", Context.MODE_PRIVATE)
    private fun observe() {
        val now = SystemClock.elapsedRealtime()
        val gap = now-lastObservation
        if (lastObservation>0 && gap in 0..180000 && current!=null) {
            add("observedMs",gap.toDouble())
            add(if(foreground) "foregroundMs" else "backgroundMs",gap.toDouble())
            if(tracking) { add("trackingMs",gap.toDouble()); add(if(stationary) "stationaryMs" else "movingMs",gap.toDouble()) }
        } else if(current!=null) current!!.put("summary",current!!.getJSONObject("summary").put("interrupted",true))
        lastObservation=now
    }
    private fun bucket() {
        val at = System.currentTimeMillis()/900000*900000
        if (current?.optLong("bucketEpoch") == at) return
        flush()
        val day = SimpleDateFormat("yyyy-MM-dd",java.util.Locale.US).apply { timeZone=TimeZone.getTimeZone(timezone) }.format(Date(at))
        val info=context!!.packageManager.getPackageInfo(context!!.packageName,0)
        val version=(info.versionName ?: "unknown")+"+"+info.versionCode
        current=JSONObject().put("id",UUID.randomUUID().toString()).put("revision",0).put("bucketEpoch",at)
            .put("bucketAt",java.time.Instant.ofEpochMilli(at).toString()).put("workDate",day).put("timezone",timezone)
            .put("appVersion",version).put("deviceModel",Build.MANUFACTURER+" "+Build.MODEL).put("schemaVersion",1)
            .put("summary",JSONObject().put("counters",JSONObject()).put("battery",JSONArray()).put("examples",JSONArray()).put("interrupted",lastObservation==0L || current==null))
    }
    private fun add(key:String,value:Double) {
        if (!value.isFinite() || value<0) return
        val c=current?.getJSONObject("summary")?.getJSONObject("counters") ?: return
        dirty=true
        if(key=="pendingCount" || key=="oldestPendingMs" || key=="nativePendingCount" || key=="nativeOldestPendingMs") c.put(key,value) else if(key.endsWith("DeliveryMaxMs")) c.put(key,maxOf(c.optDouble(key,0.0),value)) else c.put(key,c.optDouble(key,0.0)+value)
    }
    private fun network(type:String, values:Map<*,*>) {
        if(type !in listOf("wifi","cellular","other","none","unknown")) return
        val now=SystemClock.elapsedRealtime()
        if(type!="unknown" && (values["connectionObservations"] as? Number)?.toInt()==1) {
            if(lastNetwork!="unknown" && lastNetwork!=type && now-lastNetworkAt<=900000) add("connectionChanges",1.0)
            lastNetwork=type;lastNetworkAt=now
        }
        if(values["connectionMeasured"] is Number) {
            val summary=current!!.getJSONObject("summary")
            val networks=summary.optJSONObject("networks") ?: JSONObject().also {summary.put("networks",it)}
            val counts=networks.optJSONObject(type) ?: JSONObject().also {networks.put(type,it)}
            values.forEach { (k,v) -> if(k is String && v is Number && v.toDouble().isFinite() && v.toDouble()>=0) counts.put(k,if(k.endsWith("DeliveryMaxMs")) maxOf(counts.optDouble(k,0.0),v.toDouble()) else counts.optDouble(k,0.0)+v.toDouble()) }
            if((values["transportFailure"] as? Number)?.toInt()==1) transportFailedAt=now
            if((values["httpSuccess"] as? Number)?.toInt()==1 && transportFailedAt>0) {
                if(now-transportFailedAt<=900000) add("observedRecoveries",1.0)
                transportFailedAt=0
            }
        }
    }
    /** Snapshot only during an existing upload. No listener, probe or wake-up. */
    fun connectionType(ctx:Context):String {
      return try {
        if(!ctx.getSharedPreferences("mobile_diagnostics",Context.MODE_PRIVATE).getBoolean("enabled",false)) return "unknown"
        val manager=ctx.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val net=manager.activeNetwork
        if(net==null) "none" else {
            val caps=manager.getNetworkCapabilities(net)
            when {caps==null -> "unknown";caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi";caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cellular";else -> "other"}
        }
    } catch(_:Throwable) {"unknown"}
    }
    fun record(ctx:Context,tenant:String?,user:String?,values:Map<String,Double>,type:String?=null,requestId:String?=null,code:String="http",attemptIdentity:String?=null) = run(ctx) {
        if(owner.isEmpty()) {owner=prefs().getString("owner","") ?: "";enabled=prefs().getBoolean("enabled",false);timezone=prefs().getString("timezone","Asia/Kolkata")!!}
        if(!enabled || owner!="$tenant:$user") return@run
        val start=SystemClock.elapsedRealtimeNanos()
        val observed=values.toMutableMap()
        if(attemptIdentity!=null) {
            if(nativeAttempts.put(attemptIdentity,true)!=null) observed["httpRetry"]=1.0
        }
        observe();bucket();observed.forEach { (key,value) -> add(key,value) }
        val summary=current!!.getJSONObject("summary")
        val features=summary.optJSONObject("features") ?: JSONObject().also {summary.put("features",it)}
        val counts=features.optJSONObject("field-days") ?: JSONObject().also {features.put("field-days",it)}
        observed.forEach { (k,v) -> if(v.isFinite() && v>=0) counts.put(k,if(k.endsWith("DeliveryMaxMs")) maxOf(counts.optDouble(k,0.0),v) else counts.optDouble(k,0.0)+v) }
        if(type!=null) network(type,observed)
        example(requestId,code)
        sample();add("collectorMicros",(SystemClock.elapsedRealtimeNanos()-start)/1000.0)
        if(SystemClock.elapsedRealtime()-lastFlush>=300000) flush()
    }
    private fun example(requestId:String?,code:String) {
        if(requestId==null || !requestId.matches(Regex("^[a-zA-Z0-9_-]{1,100}$"))) return
        val allowed=listOf("http","slow","network","connect_timeout","send_timeout","receive_timeout","connection","tls","transport_unknown","dns")
        if(code !in allowed) return
        val day=current!!.getString("workDate")
        val key="examples:$owner:$day"
        val count=prefs().getInt(key,0)
        if(count<20) {
            current!!.getJSONObject("summary").getJSONArray("examples").put(JSONObject().put("requestId",requestId).put("code",code))
            prefs().edit().putInt(key,count+1).apply()
        }
    }
    private fun sample() {
        val now=SystemClock.elapsedRealtime()
        if(lastSample!=0L && now-lastSample<900000) return
        val cpu=Process.getElapsedCpuTime()
        if(lastSample!=0L && now-lastSample<=1200000 && cpu>=lastCpu) add("cpuMs",(cpu-lastCpu).toDouble())
        lastCpu=cpu;lastSample=now
        add("memorySamples",1.0)
        add("memoryBytes",android.os.Debug.getPss().toDouble()*1024)
        val intent=context!!.registerReceiver(null,IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level=intent?.getIntExtra(BatteryManager.EXTRA_LEVEL,-1) ?: -1
        val scale=intent?.getIntExtra(BatteryManager.EXTRA_SCALE,100) ?: 100
        val power=context!!.getSystemService(Context.POWER_SERVICE) as PowerManager
        val b=JSONObject().put("at",java.time.Instant.now().toString()).put("level",if(level>=0 && scale>0) level*100/scale else JSONObject.NULL)
            .put("charging",(intent?.getIntExtra(BatteryManager.EXTRA_PLUGGED,0) ?: 0)!=0)
            .put("thermal",if(Build.VERSION.SDK_INT>=29) power.currentThermalStatus else JSONObject.NULL)
            .put("powerSave",power.isPowerSaveMode).put("restricted",!power.isIgnoringBatteryOptimizations(context!!.packageName))
        val samples=current!!.getJSONObject("summary").getJSONArray("battery")
        if(samples.length()<2) samples.put(b)
    }
    private fun flush() {
        val flushStarted=SystemClock.elapsedRealtimeNanos()
        val c=current ?: return
        if(!dirty) return
        if(c.getJSONObject("summary").getJSONObject("counters").length()==0) return
        add("localWrites",1.0)
        c.put("revision",c.getInt("revision")+1)
        val payload=JSONObject(c.toString());payload.remove("bucketEpoch")
        database().execSQL("INSERT INTO buckets(id,owner,at,revision,payload) VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,payload=excluded.payload",arrayOf(c.getString("id"),owner,c.getLong("bucketEpoch"),c.getInt("revision"),payload.toString()))
        dirty=false
        lastFlush=SystemClock.elapsedRealtime()
        prefs().all.keys.filter { it.startsWith("examples:") && !it.endsWith(c.getString("workDate")) }.forEach { prefs().edit().remove(it).apply() }
        database().execSQL("DELETE FROM buckets WHERE at < ?",arrayOf(System.currentTimeMillis()-7*86400000L))
        // Bound logical data; SQLite reuses freed pages within the hard page ceiling.
        database().rawQuery("SELECT COALESCE(SUM(length(payload)+length(owner)+256),0) FROM buckets",null).use {
            it.moveToFirst()
            if(it.getLong(0)>1000000) database().execSQL("DELETE FROM buckets WHERE id IN (SELECT id FROM buckets ORDER BY at LIMIT 32)")
        }
        add("collectorMicros",(SystemClock.elapsedRealtimeNanos()-flushStarted)/1000.0)
    }
    private fun run(ctx:Context, task:()->Unit) { executor.execute { try { context=ctx.applicationContext; task() } catch (_:Throwable) { /* Diagnostics never breaks business work. */ } } }
    fun event(ctx:Context, tenant:String?, user:String?, key:String,value:Double=1.0, mode:Boolean?=null) = run(ctx) {
        if(context==null) return@run
        if(owner.isEmpty()) {
            owner=prefs().getString("owner","") ?: "";enabled=prefs().getBoolean("enabled",false);timezone=prefs().getString("timezone","Asia/Kolkata")!!
        }
        if(!enabled || owner!="$tenant:$user") return@run
        val start=SystemClock.elapsedRealtimeNanos()
        observe();bucket();add(key,value)
        if(key=="trackingMs") tracking=mode==true
        if(key=="locationCallbacks") { stationary=mode==true; tracking=true }
        sample();add("collectorMicros",(SystemClock.elapsedRealtimeNanos()-start)/1000.0)
        if(SystemClock.elapsedRealtime()-lastFlush>=300000 || key=="trackingMs" && mode==false) flush()
    }
    fun lifecycle(ctx:Context,visible:Boolean) = run(ctx) {
        observe()
        foreground=visible
        if(enabled) { bucket();add("foregroundMs",0.0);sample();flush() }
    }
    fun register(messenger:BinaryMessenger,ctx:Context) {
        MethodChannel(messenger,"com.neusaat.avenza/diagnostics").setMethodCallHandler { call,result ->
            run(ctx) {
                val args=call.arguments as? Map<*,*> ?: emptyMap<Any,Any>()
                val requestOwner="${args["tenant"]}:${args["user"]}"
                var answer:Any?=null
                try {
                    when(call.method) {
                        "configure" -> {
                            val next=args["enabled"]==true
                            if(owner!=requestOwner || timezone!=args["timezone"] || !next) { observe();flush();current=null;lastObservation=0;lastCpu=Process.getElapsedCpuTime();tracking=false;lastNetwork="unknown";lastNetworkAt=0;transportFailedAt=0;nativeAttempts.clear() }
                            if (!next) { current=null; lastObservation=0; lastCpu=Process.getElapsedCpuTime() }
                            owner=requestOwner; enabled=next; timezone=args["timezone"] as? String ?: "Asia/Kolkata"
                            prefs().edit().putString("owner",owner).putBoolean("enabled",enabled).putString("timezone",timezone).apply()
                        }
                        "event" -> if(enabled && owner==requestOwner) {
                            val overheadStart=SystemClock.elapsedRealtimeNanos()
                            observe();bucket()
                            val values=args["values"] as? Map<*,*> ?: emptyMap<Any,Any>()
                            values.forEach { (k,v) -> if(k is String && v is Number) add(k,v.toDouble()) }
                            val networkType=args["network"] as? String
                            if(networkType!=null) network(networkType,values)
                            val feature=args["feature"] as? String
                            if(feature!=null && feature in listOf("auth","field-days","visits","doctors","tour-plan","dashboard","orders","samples","mobile","other")) {
                                val summary=current!!.getJSONObject("summary")
                                val features=summary.optJSONObject("features") ?: JSONObject().also {summary.put("features",it)}
                                val counts=features.optJSONObject(feature) ?: JSONObject().also {features.put(feature,it)}
                                values.forEach { (k,v) -> if(k is String && v is Number && v.toDouble()>=0) counts.put(k,if(k.endsWith("DeliveryMaxMs")) maxOf(counts.optDouble(k,0.0),v.toDouble()) else counts.optDouble(k,0.0)+v.toDouble()) }
                            }
                            example(args["requestId"] as? String,args["code"] as? String ?: "http")
                            sample()
                            add("collectorMicros",(SystemClock.elapsedRealtimeNanos()-overheadStart)/1000.0)
                            if(SystemClock.elapsedRealtime()-lastFlush>=300000 || args["foreground"]==false) flush()
                        }
                        "lease" -> if(enabled && owner==requestOwner) {
                            val now=System.currentTimeMillis()
                            val lease=prefs().getLong("leaseUntil",0)
                            val next=prefs().getLong("next:$owner",0)
                            val success=prefs().getLong("success:$owner",0)
                            val checkout=args["checkout"]==true
                            if(now>=lease && now>=next && (now-success>=21600000 || checkout && now-success>=60000)) {
                                val token=UUID.randomUUID().toString()
                                prefs().edit().putLong("leaseUntil",now+120000).putString("leaseToken",token).apply();answer=token
                            }
                        }
                        "release" -> if(prefs().getString("leaseToken",null)==args["lease"]) {
                            val edit=prefs().edit().putLong("leaseUntil",0).remove("leaseToken")
                            if(args["success"]==true) edit.putLong("success:$requestOwner",System.currentTimeMillis()).putLong("next:$requestOwner",0)
                            else edit.putLong("next:$requestOwner",(args["retryAt"] as? Number)?.toLong() ?: System.currentTimeMillis()+300000)
                            edit.apply()
                        }
                        "pending" -> if(enabled && owner==requestOwner) {
                            if(args["flush"]==true) { observe();flush() }
                            val installation=prefs().getString("installation",null) ?: UUID.randomUUID().toString().also { prefs().edit().putString("installation",it).apply() }
                            database().execSQL("DELETE FROM buckets WHERE at < ?",arrayOf(System.currentTimeMillis()-7*86400000L))
                            val rows=JSONArray();var size=0
                            database().rawQuery("SELECT payload FROM buckets WHERE owner=? AND revision>ack ORDER BY at LIMIT 32",arrayOf(owner)).use { cursor ->
                                while(cursor.moveToNext()) { val p=cursor.getString(0);if(size+p.toByteArray().size>60000) break;rows.put(JSONObject(p));size+=p.toByteArray().size }
                            }
                            answer=JSONObject().put("installationId",installation).put("buckets",rows).toString()
                        }
                        "ack" -> if(owner==requestOwner) {
                            val list=args["acknowledged"] as? List<*> ?: emptyList<Any>()
                            list.forEach { val row=it as? Map<*,*> ?: return@forEach
                                database().execSQL("UPDATE buckets SET ack=MAX(ack,?) WHERE id=? AND owner=? AND revision>=?",arrayOf(row["revision"],row["id"],owner,row["revision"])) }
                            answer=true
                        }
                    }
                    android.os.Handler(android.os.Looper.getMainLooper()).post { result.success(answer) }
                } catch (_:Throwable) { android.os.Handler(android.os.Looper.getMainLooper()).post { result.success(null) } }
            }
        }
    }
}
