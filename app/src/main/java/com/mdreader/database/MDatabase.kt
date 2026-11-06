package com.mdreader.database

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.TypeConverters

@Database(entities = [FileEntity::class, LinkIndexEntity::class], version = 2, exportSchema = false)
@TypeConverters(Converters::class)
abstract class MDatabase : RoomDatabase() {
    abstract fun fileDao(): FileDao
    abstract fun linkIndexDao(): LinkIndexDao

    companion object {
        @Volatile
        private var INSTANCE: MDatabase? = null

        fun getDatabase(context: Context): MDatabase {
            return INSTANCE ?: synchronized(this) {
                val instance = Room.databaseBuilder(
                    context.applicationContext,
                    MDatabase::class.java,
                    "md_db"
                ).fallbackToDestructiveMigration()
                .build()
                INSTANCE = instance
                instance
            }
        }
    }
}
